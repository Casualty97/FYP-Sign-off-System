// Owner: Role 1, Zihan. Previous team: Nick (20).
// Part 2/17 of the feedback page: RP bear companion messages, flow progress helpers, bear behaviour (load order in feedback.html).
// Interactive RP teddy bear companion messages - changes made by nick
let rpBearSpeechTimer = null;
let rpBearInteractionCount = 0;
let rpBearLastPageId = null; // Guided companion page memory - changes made by nick
const RP_BEAR_ANIMATIONS = ['wave', 'dance', 'think', 'jump'];
let rpBearAnimationRequest = 0;
let rpBearPlayer;

async function createRpBearPlayer(companion, fallback) {
    const { THREE, GLTFLoader, MeshoptDecoder } = await import('/3dTree/vendor/three-runtime.js');
    const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    const width = 220;
    const height = 258;
    renderer.setSize(width, height);
    const canvas = renderer.domElement;
    canvas.setAttribute('aria-hidden', 'true');
    canvas.style.pointerEvents = 'none';
    canvas.style.maxWidth = '52vw';
    canvas.style.height = 'auto';
    // Close the gap above the bear left by the camera framing.
    canvas.style.marginTop = '-26px';
    canvas.style.display = 'none';
    fallback.after(canvas);

    const scene = new THREE.Scene();
    const camera = new THREE.OrthographicCamera();
    scene.add(new THREE.HemisphereLight(0xffffff, 0xb29b88, 1.35));
    const key = new THREE.DirectionalLight(0xffffff, 1.25);
    key.position.set(3, 5, 5);
    scene.add(key);

    function restoreBearColors(mesh) {
        const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        const isOutline = name => /outline|inverted.?hull/i.test(name);
        if (isOutline(mesh.name) || materials.every(material => isOutline(material.name))) {
            mesh.visible = false;
            return;
        }

        function restore(material) {
            if (isOutline(material.name)) {
                // Blender's outline shell can cover the bear if exported double-sided.
                const hidden = material.clone();
                hidden.visible = false;
                return hidden;
            }
            const name = (mesh.name + ' ' + material.name).toLowerCase();
            if (/eye.*(shine|glint|white)|highlight/.test(name)) return material;

            let color;
            if (/bow|ribbon|trim|scarf|hood|green/.test(name)) color = 0x23824f;
            else if (/gown|sleeve|cap|mortarboard/.test(name)) color = 0x22282d;
            else if (/muzzle|foot.?pad|inner.?ear|ear.?inner|light.?fur/.test(name)) color = 0xf1c794;
            else if (/nose|mouth|brow|eye/.test(name)) color = 0x422b24;
            else if (/fur|bear|head|body|paw|foot|ear|arm/.test(name)) color = 0xdba56b;
            else return material;

            // Explicit colours for these parts avoid exported toon textures or
            // emissive values whitening the bear in the guide's lighting.
            return new THREE.MeshStandardMaterial({
                name: material.name,
                color,
                roughness: 0.9,
                side: THREE.FrontSide
            });
        }

        const restored = materials.map(restore);
        mesh.material = Array.isArray(mesh.material) ? restored : restored[0];
    }

    function getThinkingPose(model) {
        let arm;
        let head;
        model.traverse(node => {
            const name = node.name.replace(/[^a-z]/gi, '').toLowerCase();
            if (!node.isMesh && /^(rightarm(controller|ctrl|pivot)?|armright(controller|ctrl|pivot)?)$/.test(name)) arm ??= node;
            if (node.isMesh && /^(bear)?head$/.test(name)) head ??= node;
        });
        if (!arm || !head) return null;

        let paw;
        const shoulder = arm.getWorldPosition(new THREE.Vector3());
        let furthest = 0;
        arm.traverse(node => {
            if (!node.isMesh || !node.visible) return;
            const center = new THREE.Box3().setFromObject(node).getCenter(new THREE.Vector3());
            const distance = center.distanceToSquared(shoulder);
            if (distance > furthest) {
                furthest = distance;
                paw = arm.worldToLocal(center);
            }
        });
        if (!paw || furthest < 0.000001) return null;
        return { arm, head, paw };
    }

    function drawBear() {
        const pose = current.thinkingPose;
        if (!pose) {
            renderer.render(scene, camera);
            return;
        }

        // Aim the shoulder at the chin without discarding the exported head movement.
        const { arm, head, paw } = pose;
        const original = arm.quaternion.clone();
        scene.updateMatrixWorld(true);
        const shoulder = arm.getWorldPosition(new THREE.Vector3());
        const from = arm.localToWorld(paw.clone()).sub(shoulder).normalize();
        const headBounds = new THREE.Box3().setFromObject(head);
        const chin = headBounds.getCenter(new THREE.Vector3());
        chin.y = headBounds.min.y + (headBounds.max.y - headBounds.min.y) * 0.12;
        chin.z = headBounds.max.z;
        const toward = chin.sub(shoulder).normalize();
        const parentRotation = arm.parent.getWorldQuaternion(new THREE.Quaternion());
        const turn = new THREE.Quaternion().setFromUnitVectors(from, toward);
        arm.quaternion.premultiply(parentRotation.clone().invert().multiply(turn).multiply(parentRotation));
        renderer.render(scene, camera);
        arm.quaternion.copy(original);
    }

    const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
    const models = new Map();
    let current;
    let frame;
    let previousTime;
    let fallbackMotion;
    let warming = false;

    function render(time) {
        if (companion.hidden) return;
        current.mixer.update(Math.max(0, Math.min((time - previousTime) / 1000, 0.1)));
        previousTime = time;
        drawBear();
        if (current.actions.some(action => action.isRunning())) frame = requestAnimationFrame(render);
    }

    function stop() {
        cancelAnimationFrame(frame);
        fallbackMotion?.cancel();
        current?.mixer.stopAllAction();
    }

    function showFallback() {
        canvas.style.display = 'none';
        fallback.style.display = '';
    }

    canvas.addEventListener('webglcontextlost', event => {
        event.preventDefault();
        stop();
        showFallback();
    });

    function loadModel(name) {
    if (!models.has(name)) {
        const pending = loader.loadAsync('/bearAnimation/' + name + '.glb').then(({ scene: model, animations }) => {
            let bearRoot;
            model.traverse(node => {
                // Blender's glTF exporter can strip spaces or add a numeric suffix.
                if (/^bear[\s_.-]*root(?:[\s_.-]*\d+)?$/i.test(node.name)) bearRoot ??= node;
            });

            model.updateMatrixWorld(true);
            const bounds = new THREE.Box3();
            const meshBounds = new THREE.Box3();
            model.traverse(node => {
                if (!node.isMesh) return;
                let ancestor = node;
                while (ancestor && ancestor !== bearRoot) ancestor = ancestor.parent;
                const isSceneProp = /floor|ground|stage|backdrop|pedestal|platform|shadow|cyclorama/i.test(
                    node.name + ' ' + (node.geometry?.name || '')
                );
                if ((bearRoot && !ancestor) || isSceneProp) {
                    node.visible = false;
                    return;
                }
                restoreBearColors(node);
                if (!node.visible) return;
                node.geometry.computeBoundingBox();
                meshBounds.copy(node.geometry.boundingBox).applyMatrix4(node.matrixWorld);
                bounds.union(meshBounds);
            });
            if (bounds.isEmpty()) throw new Error(name + '.glb has no visible geometry.');
            const tracks = new Map();
            let firstMotion = Infinity;
            for (const clip of animations) {
                for (const track of clip.tracks) {
                    const stride = track.getValueSize();
                    const firstChange = track.values.findIndex((value, index) =>
                        index >= stride && Math.abs(value - track.values[index % stride]) > 0.00001
                    );
                    const moving = firstChange !== -1;
                    if (moving) {
                        const start = track.times[Math.floor(firstChange / stride) - 1];
                        firstMotion = Math.min(firstMotion, start);
                    }

                    // Held transforms still matter, for example a paw held at the chin.
                    // A held transform must never override a moving track for the same joint.
                    const previous = tracks.get(track.name);
                    if (!previous || (moving && (!previous.moving || previous.track.times.length < track.times.length))) {
                        tracks.set(track.name, { track, moving });
                    }
                }
            }
            const mixer = new THREE.AnimationMixer(model);
            const actions = [];
            if (Number.isFinite(firstMotion)) {
                const clip = new THREE.AnimationClip(name, -1, Array.from(tracks.values(), entry => entry.track));
                const action = mixer.clipAction(clip);
                action.setLoop(THREE.LoopOnce, 1);
                action.clampWhenFinished = true;
                actions.push(action);
            }
            const thinkingPose = name === 'think' ? getThinkingPose(model) : null;
            return { model, bounds, mixer, actions, firstMotion, thinkingPose };
        }).catch(error => {
            models.delete(name);
            throw error;
        });
        models.set(name, pending);
    }
        return models.get(name);
    }

    async function warmModels() {
        for (const name of RP_BEAR_ANIMATIONS) {
            try {
                await loadModel(name);
            } catch (error) {
                console.warn('Could not preload ' + name + ' bear:', error);
            }
        }
    }

    return {
        stop,
        async play(name, request) {
            const next = await loadModel(name);
            if (request !== rpBearAnimationRequest || companion.hidden) return;

            stop();
            if (current) scene.remove(current.model);
            current = next;
            scene.add(next.model);
            const center = next.bounds.getCenter(new THREE.Vector3());
            const size = next.bounds.getSize(new THREE.Vector3());
            const halfHeight = Math.max(size.y, size.x * height / width, size.z) * 0.72;
            const halfWidth = halfHeight * width / height;
            camera.left = -halfWidth;
            camera.right = halfWidth;
            camera.top = halfHeight;
            camera.bottom = -halfHeight;
            camera.position.copy(center).add(new THREE.Vector3(halfHeight * 0.3, halfHeight * 0.18, halfHeight * 3));
            camera.lookAt(center);
            camera.updateProjectionMatrix();

            next.actions.forEach(action => {
                action.reset().play();
                action.time = next.firstMotion;
            });
            next.mixer.update(0);
            drawBear();
            canvas.style.display = 'block';
            fallback.style.display = 'none';
            previousTime = performance.now();
            if (!warming) {
                warming = true;
                void warmModels();
            }
            if (next.actions.length) {
                frame = requestAnimationFrame(render);
            } else {
                console.warn(name + '.glb has no moving keyframes; playing the guide fallback.');
                const motions = {
                    wave: ['rotate(-9deg)', 'rotate(9deg)', 'rotate(-9deg)', 'rotate(9deg)'],
                    dance: ['translateX(-12px) rotate(-9deg)', 'translateX(12px) rotate(9deg)', 'translateX(-12px) rotate(-9deg)'],
                    think: ['rotate(8deg)', 'rotate(8deg)', 'rotate(-5deg)'],
                    jump: ['translateY(-30px)', 'translateY(0)', 'translateY(-14px)']
                };
                fallbackMotion = canvas.animate(['none', ...motions[name], 'none'].map(transform => ({ transform })), {
                    duration: name === 'think' ? 1500 : 1050,
                    easing: 'ease-in-out'
                });
            }
        }
    };
}

async function playRpBearAnimation(companion, name) {
    const fallback = companion.querySelector('.rp-bear');
    if (!fallback) return;
    const request = ++rpBearAnimationRequest;
    try {
        rpBearPlayer ??= createRpBearPlayer(companion, fallback);
        const player = await rpBearPlayer;
        if (request === rpBearAnimationRequest && !companion.hidden) await player.play(name, request);
    } catch (error) {
        console.warn('Could not play the bear animation:', error);
    }
}

const RP_BEAR_PAGE_MESSAGES = {
    'details-page': 'Hi, I am Beary from RP. Add your name and email, then I will guide you onward.',
    'feedback-page': 'Time for feedback. Answer the cards honestly; quick answers are okay.',
    'pledge-page': 'Choose a focus and make one small pledge. I can suggest one if you tap a tip.',
    'photo-choice-page': 'Pick your keepsake moment. Photo, boomerang, upload, or skip all work.',
    'photo-page': 'Try a filter, look at the camera, then capture when you are ready.',
    'file-upload-page': 'Upload a clear photo and I will help you move to styling.',
    'style-page': 'Choose a frame you like. This is the memory we will email to you.',
    'confirmation-page': 'Final check. If everything looks good, submit and I will celebrate with you.',
    'thankyou-page': 'You did it. Thanks for adding your voice to the RP community.'
};
const RP_BEAR_TIPS = { // Step-by-step visitor guide tips - changes made by nick
    'details-page': [
        'Use the email you can check later so your keepsake reaches you.',
        'Your name helps personalize the visit summary.'
    ],
    'feedback-page': [
        'If a question has a star, answer it before continuing.',
        'For ratings, tap the option that feels closest. No overthinking needed.'
    ],
    'pledge-page': [
        'A strong pledge has an action, a number, and a timeframe.',
        'Example: Bring a reusable bottle for 3 school days this week.'
    ],
    'photo-choice-page': [
        'Boomerang creates a moving keepsake for your email.',
        'Skipping photo is okay; your feedback still counts.'
    ],
    'photo-page': [
        'Keep your face in the frame until the capture finishes.',
        'Swipe the filter tray to try different animated cosmetics.'
    ],
    'file-upload-page': [
        'Use a bright, clear image for the best frame result.',
        'After upload, choose a style for the final keepsake.'
    ],
    'style-page': [
        'The selected frame is applied before your email is sent.',
        'Boomerangs are saved as animated GIFs for email.'
    ],
    'confirmation-page': [
        'Check your email address before submitting.',
        'You can go back if anything needs changing.'
    ],
    'thankyou-page': [
        'Your email should arrive shortly if email sending is enabled.',
        'Tap home when you are ready for the next visitor.'
    ]
};
const RP_BEAR_LOCALIZED_MESSAGES = { // Multilingual RP guide messages (DONE BY NICK)
    zh: {
        'details-page': '你好，我是RP小熊。填好姓名和电邮，我会带你继续。',
        'feedback-page': '现在回答反馈问题。按真实想法选择就好。',
        'pledge-page': '选择一个环保重点，再写一个小承诺。',
        'photo-choice-page': '选择照片、动图、上传，或跳过照片。',
        'photo-page': '看向镜头，试试滤镜，准备好就拍照。',
        'file-upload-page': '上传清晰照片，然后继续选择样式。',
        'style-page': '选择你喜欢的相框，这会成为你的纪念照。',
        'confirmation-page': '最后检查一次。没问题就提交。',
        'thankyou-page': '完成了。谢谢你为RP社区发声。'
    },
    ms: {
        'details-page': 'Hai, saya Beary dari RP. Isi nama dan e-mel, kemudian saya bantu langkah seterusnya.',
        'feedback-page': 'Masa untuk maklum balas. Jawab dengan jujur dan ringkas.',
        'pledge-page': 'Pilih fokus dan tulis satu ikrar kecil yang boleh dibuat.',
        'photo-choice-page': 'Pilih foto, boomerang, muat naik, atau langkau foto.',
        'photo-page': 'Pandang kamera, cuba penapis, kemudian ambil foto.',
        'file-upload-page': 'Muat naik foto yang jelas, kemudian pilih gaya.',
        'style-page': 'Pilih bingkai kegemaran anda untuk kenangan ini.',
        'confirmation-page': 'Semak kali terakhir. Jika semuanya betul, hantar.',
        'thankyou-page': 'Selesai. Terima kasih kerana menyumbang kepada komuniti RP.'
    },
    ta: {
        'details-page': 'வணக்கம், நான் RP Beary. பெயரும் மின்னஞ்சலும் நிரப்புங்கள்; அடுத்த படிக்கு உதவுவேன்.',
        'feedback-page': 'இப்போது கருத்தை பகிருங்கள். உண்மையாகவும் சுருக்கமாகவும் பதிலளிக்கலாம்.',
        'pledge-page': 'ஒரு ESG கவனத்தைத் தேர்ந்து, சிறிய உறுதியை எழுதுங்கள்.',
        'photo-choice-page': 'புகைப்படம், பூமராங், பதிவேற்றம் அல்லது தவிர்க்கலாம்.',
        'photo-page': 'கேமராவை நோக்கி, வடிகட்டியை முயற்சி செய்து படம் எடுக்கவும்.',
        'file-upload-page': 'தெளிவான புகைப்படத்தை பதிவேற்றி, பாணியைத் தேர்ந்தெடுக்கவும்.',
        'style-page': 'உங்களுக்கு பிடித்த சட்டகத்தைத் தேர்ந்தெடுக்கவும்.',
        'confirmation-page': 'கடைசியாக சரிபார்க்கவும். சரி என்றால் சமர்ப்பிக்கவும்.',
        'thankyou-page': 'முடிந்தது. RP சமூகத்திற்காக உங்கள் குரலை பகிர்ந்ததற்கு நன்றி.'
    }
};
const RP_BEAR_LOCALIZED_TIPS = { // Multilingual RP guide tips (DONE BY NICK)
    zh: {
        'details-page': ['使用你能查看的电邮，这样纪念照会发送给你。'],
        'feedback-page': ['如果题目有星号，请先回答再继续。'],
        'pledge-page': ['好的承诺包含行动、数量和时间。'],
        'photo-page': ['拍摄结束前，请把脸保持在画面中。'],
        'style-page': ['选中的相框会用于最后的电邮纪念照。']
    },
    ms: {
        'details-page': ['Gunakan e-mel yang boleh anda semak supaya kenangan sampai kepada anda.'],
        'feedback-page': ['Jika soalan bertanda bintang, jawab dahulu sebelum teruskan.'],
        'pledge-page': ['Ikrar yang kuat ada tindakan, nombor dan tempoh masa.'],
        'photo-page': ['Pastikan muka anda dalam bingkai sehingga tangkapan selesai.'],
        'style-page': ['Bingkai yang dipilih akan digunakan dalam kenangan e-mel anda.']
    },
    ta: {
        'details-page': ['நினைவுப் படம் சேர வேண்டிய மின்னஞ்சலை பயன்படுத்துங்கள்.'],
        'feedback-page': ['நட்சத்திரம் உள்ள கேள்விக்கு தொடர்வதற்கு முன் பதிலளிக்கவும்.'],
        'pledge-page': ['வலுவான உறுதியில் செயல், எண், காலக்கெடு இருக்கும்.'],
        'photo-page': ['படம் எடுக்கும் வரை முகத்தை சட்டகத்துக்குள் வைத்திருக்கவும்.'],
        'style-page': ['தேர்ந்த சட்டகம் மின்னஞ்சல் நினைவில் பயன்படுத்தப்படும்.']
    }
};
const RP_BEAR_PAGE_ACTIONS = { // Interactive teddy guide quick actions - changes made by nick
    'details-page': [{ label: 'What next?', message: 'Fill in your details, then tap Continue to Feedback.' }],
    'feedback-page': [{ label: 'Help', message: 'Answer each visible question. I will point out anything missing.' }],
    'pledge-page': [{ label: 'Pledge tip', message: 'Try: I will do one clear action at least 3 times this week.' }],
    'photo-choice-page': [{ label: 'Boomerang?', message: 'Boomerang records a short moving keepsake and sends it as a GIF.' }],
    'photo-page': [{ label: 'Photo tip', message: 'Face the camera, stay still for a moment, then tap Capture.' }],
    'file-upload-page': [{ label: 'Upload tip', message: 'Choose a clear photo, then continue to style selection.' }],
    'style-page': [{ label: 'Style tip', message: 'Pick the frame you like best. I will remember it for the email.' }],
    'confirmation-page': [{ label: 'Check', message: 'Name, email, pledge, answers, and photo are ready for final submit.' }],
    'thankyou-page': [{ label: 'Yay', message: 'Thank you for finishing the visit. That was a smooth run.' }]
};
const RP_BEAR_CELEBRATIONS = [
    'Nice, that step is done.',
    'Good progress. I am right here with you.',
    'That was smooth. Next stop coming up.',
    'Great, you are moving through the form nicely.'
];

function getStepForPage(pageId) {
    return FLOW_STEPS.find(step => step.pageIds.includes(pageId));
}

function getFlowPageOrderIndex(pageId) {
    const index = FLOW_PAGE_IDS.indexOf(pageId);
    return index === -1 ? FLOW_PAGE_IDS.length : index;
}

function getVisibleFlowPageId() {
    return FLOW_PAGE_IDS.find(id => {
        const page = document.getElementById(id);
        return page && page.style.display !== 'none';
    }) || null;
}

function clearFlowSlideClasses(page) {
    if (!page) return;
    page.classList.remove(
        'flow-slide-transitioning',
        'flow-slide-enter-right',
        'flow-slide-enter-left',
        'flow-slide-exit-left',
        'flow-slide-exit-right'
    );
}

function shouldSkipFlowSlideTransition(currentPage, nextPage) {
    return !currentPage ||
        !nextPage ||
        currentPage === nextPage ||
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function updateProgressIndicator(activePageId) {
    const activeStep = getStepForPage(activePageId);
    if (!activeStep) return;

    const activeIndex = FLOW_STEPS.findIndex(step => step.key === activeStep.key);
    document.querySelectorAll('.step-progress').forEach(progress => {
        progress.querySelectorAll('.progress-step').forEach((stepEl, index) => {
            stepEl.classList.toggle('active', index === activeIndex);
            stepEl.classList.toggle('complete', index < activeIndex);
        });
    });
}

function getRpBearLanguageCode() { // Speech language mapping for RP guide (DONE BY NICK)
    const language = typeof currentLanguage === 'string' ? currentLanguage : 'en';
    return {
        en: 'en-SG',
        zh: 'zh-CN',
        ms: 'ms-MY',
        ta: 'ta-IN'
    }[language] || 'en-SG';
}

function getRpBearPageMessage(pageId) { // Multilingual RP guide message resolver (DONE BY NICK)
    const language = typeof currentLanguage === 'string' ? currentLanguage : 'en';
    return RP_BEAR_LOCALIZED_MESSAGES[language]?.[pageId] ||
        RP_BEAR_PAGE_MESSAGES[pageId] ||
        'I am here if you need a nudge.';
}

function speakRpBearMessage(message) { // Optional RP guide voice prompt (DONE BY NICK)
    if (!rpBearVoiceEnabled || !('speechSynthesis' in window) || !message) return;
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(message);
    utterance.lang = getRpBearLanguageCode();
    utterance.rate = 1.04;
    const language = utterance.lang.toLowerCase();
    const family = language.split('-')[0];
    // Voice names vary by device. Prefer a child voice, then a boyish character voice, in the guide's language.
    const childNames = /\b(boy|child|kid|junior)\b/i;
    const characterNames = /\b(albert|fred|guy|david|mark|ryan|yunjian|yunxi|yunyang|osman|valluvar)\b/i;
    const matchingVoices = window.speechSynthesis.getVoices().filter(voice =>
        voice.lang.toLowerCase().split('-')[0] === family
    );
    const exactLanguage = voice => voice.lang.toLowerCase() === language;
    const childVoices = matchingVoices.filter(voice => childNames.test(voice.name));
    const characterVoices = matchingVoices.filter(voice => characterNames.test(voice.name));
    const child = childVoices.find(exactLanguage) || childVoices[0];
    const voice = child || characterVoices.find(exactLanguage) || characterVoices[0];
    if (voice) utterance.voice = voice;
    utterance.pitch = child ? 1.12 : 1.55;
    window.speechSynthesis.speak(utterance);
}

function updateRpBearVoiceToggle() { // RP guide voice toggle UI (DONE BY NICK)
    const toggle = document.getElementById('rp-bear-voice-toggle');
    if (!toggle) return;
    toggle.setAttribute('aria-pressed', rpBearVoiceEnabled ? 'true' : 'false');
    toggle.classList.toggle('active', rpBearVoiceEnabled);
    toggle.innerHTML = `
        <i class="fa-solid ${rpBearVoiceEnabled ? 'fa-volume-high' : 'fa-volume-xmark'}" aria-hidden="true"></i>
        <span>Voice</span>
    `;
}

function toggleRpBearVoice() { // Visitor-controlled RP guide audio toggle (DONE BY NICK)
    rpBearVoiceEnabled = !rpBearVoiceEnabled;
    localStorage.setItem(RP_BEAR_VOICE_KEY, String(rpBearVoiceEnabled));
    updateRpBearVoiceToggle();
    setRpBearSpeech(rpBearVoiceEnabled ? 'Voice guide is on.' : 'Voice guide is off.', true);
}

function setRpBearSpeech(message, shouldPop = false) { // changes made by nick
    const companion = document.getElementById('rp-bear-companion');
    const speech = document.getElementById('rp-bear-speech');
    if (!companion || !speech) return;

    speech.textContent = message;
    speakRpBearMessage(message);
    companion.classList.add('is-speaking');

    if (shouldPop) {
        companion.classList.remove('is-excited', 'is-waving');
        void companion.offsetWidth;
        companion.classList.add('is-excited', 'is-waving');
    }

    if (rpBearSpeechTimer) {
        clearTimeout(rpBearSpeechTimer);
    }

    rpBearSpeechTimer = setTimeout(() => {
        companion.classList.remove('is-speaking', 'is-excited', 'is-waving');
        rpBearSpeechTimer = null;
    }, shouldPop ? 3600 : 2600);
}

function getRpBearStepText(pageId) { // changes made by nick
    const step = getStepForPage(pageId);
    if (!step) {
        return pageId === 'thankyou-page' ? 'Complete' : 'Guide';
    }

    const stepIndex = FLOW_STEPS.findIndex(item => item.key === step.key);
    return `Step ${stepIndex + 1} of ${FLOW_STEPS.length}: ${step.label}`;
}

function getRpBearTip(pageId) { // changes made by nick
    const language = typeof currentLanguage === 'string' ? currentLanguage : 'en';
    const tips = RP_BEAR_LOCALIZED_TIPS[language]?.[pageId] || RP_BEAR_TIPS[pageId] || ['Tap me any time for a small hint.'];
    const tipIndex = rpBearInteractionCount % tips.length;
    return tips[tipIndex];
}

function renderRpBearActions(pageId) { // changes made by nick
    const actions = document.getElementById('rp-bear-actions');
    if (!actions) return;

    const pageActions = RP_BEAR_PAGE_ACTIONS[pageId] || [{ label: 'Tip', message: getRpBearTip(pageId) }];
    actions.innerHTML = pageActions.map((action, index) => `
        <span
            class="rp-bear-action"
            data-bear-action-index="${index}"
        >${action.label}</span>
    `).join('');
}

function setRpBearMood(mood) { // changes made by nick
    const companion = document.getElementById('rp-bear-companion');
    if (!companion) return;
    companion.classList.remove('mood-thinking', 'mood-success', 'mood-alert');
    if (mood) companion.classList.add(`mood-${mood}`);
}

function cheerRpBear(message) { // changes made by nick
    setRpBearMood('success');
    setRpBearSpeech(message, true);
    setTimeout(() => setRpBearMood(null), 2400);
}

function nudgeRpBear(message) { // changes made by nick
    setRpBearMood('alert');
    setRpBearSpeech(message, true);
    setTimeout(() => setRpBearMood(null), 3000);
}

function updateRpBearCompanion(pageId) { // changes made by nick
    const companion = document.getElementById('rp-bear-companion');
    const progress = document.getElementById('rp-bear-progress');
    if (!companion) return;

    const shouldShow = FLOW_PAGE_IDS.includes(pageId);
    companion.hidden = !shouldShow;

    if (!shouldShow) {
        companion.classList.remove('is-speaking', 'is-excited', 'is-waving', 'mood-thinking', 'mood-success', 'mood-alert');
        rpBearLastPageId = null;
        rpBearInteractionCount = 0;
        rpBearAnimationRequest += 1;
        rpBearPlayer?.then(player => player.stop()).catch(() => {});
        return;
    }

    if (progress) progress.textContent = getRpBearStepText(pageId);
    renderRpBearActions(pageId);
    setRpBearMood(pageId === 'confirmation-page' ? 'thinking' : null);
    const pageChanged = pageId !== rpBearLastPageId;
    setRpBearSpeech(getRpBearPageMessage(pageId), pageChanged);
    if (pageChanged) playRpBearAnimation(companion, 'jump');
    rpBearLastPageId = pageId;
}

function setupRpBearCompanion() { // changes made by nick
    const companion = document.getElementById('rp-bear-companion');
    if (!companion) return;

    companion.addEventListener('click', (event) => {
        const voiceToggle = event.target.closest('#rp-bear-voice-toggle');
        if (voiceToggle) {
            event.preventDefault();
            toggleRpBearVoice();
            resetInactivityTimer();
            return;
        }

        const actionTarget = event.target.closest('.rp-bear-action');
        const pageId = activeFlowPageId || getVisibleFlowPageId();
        if (actionTarget) {
            const pageActions = RP_BEAR_PAGE_ACTIONS[pageId] || [];
            const action = pageActions[Number(actionTarget.dataset.bearActionIndex)] || { message: getRpBearTip(pageId) };
            setRpBearSpeech(action.message, true);
            resetInactivityTimer();
            return;
        }

        const message = getRpBearTip(pageId);
        const animation = RP_BEAR_ANIMATIONS[rpBearInteractionCount % RP_BEAR_ANIMATIONS.length];
        rpBearInteractionCount += 1;
        playRpBearAnimation(companion, animation);
        setRpBearSpeech(message, true);
        resetInactivityTimer();
    });

    companion.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            companion.click();
        }
    });

    updateRpBearVoiceToggle();
}

