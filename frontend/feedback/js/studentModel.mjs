// Original stylized RP student guide. All geometry and animations render locally.
export function createStudentModel(THREE, gesture) {
    const scene = new THREE.Group();
    const body = new THREE.Group();
    scene.add(body);

    const material = color => new THREE.MeshStandardMaterial({ color, roughness: 0.85 });
    const skin = material(0xf2b78c);
    const hair = material(0x211a19);
    const shirt = material(0x191b1a);
    const trousers = material(0x343332);
    const shoes = material(0xf3f0e9);
    const eyes = material(0x442c22);
    const sphere = new THREE.SphereGeometry(1, 32, 24);

    function shape(parent, surface, x, y, z, width, height, depth) {
        const mesh = new THREE.Mesh(sphere, surface);
        mesh.position.set(x, y, z);
        mesh.scale.set(width, height, depth);
        parent.add(mesh);
        return mesh;
    }

    function pivot(parent, name, x, y, z = 0) {
        const group = new THREE.Group();
        group.name = name;
        group.position.set(x, y, z);
        parent.add(group);
        return group;
    }

    // A revolved profile gives the clothing a hem and seams without the pinched
    // ends of stacked spheres. Depth scales the round profile into an oval.
    function profile(parent, surface, x, y, z, depth, points) {
        const geometry = new THREE.LatheGeometry(
            points.map(([radius, height]) => new THREE.Vector2(radius, height)), 48
        );
        const mesh = new THREE.Mesh(geometry, surface);
        mesh.position.set(x, y, z);
        mesh.scale.z = depth;
        parent.add(mesh);
        return mesh;
    }

    profile(body, shirt, 0, 0, 0, 0.60, [
        [0, 1.04], [0.27, 1.04], [0.31, 1.07], [0.31, 1.20], [0.32, 1.40],
        [0.348, 1.54], [0.33, 1.61], [0.276, 1.675], [0.195, 1.723], [0.115, 1.75], [0, 1.75]
    ]);
    shape(body, skin, 0, 1.78, 0, 0.10, 0.12, 0.09);
    shape(body, trousers, 0, 1.00, 0, 0.279, 0.155, 0.165);
    const sole = material(0xd8d4cd);
    for (const side of [-1, 1]) {
        profile(body, trousers, side * 0.14, 0, 0, 1.08, [
            [0, 0.21], [0.106, 0.21], [0.115, 0.25], [0.115, 0.55],
            [0.136, 0.82], [0.143, 0.98], [0.127, 1.08], [0, 1.08]
        ]);
        shape(body, sole, side * 0.14, 0.115, 0.086, 0.125, 0.04, 0.216);
        shape(body, shoes, side * 0.14, 0.167, 0.084, 0.124, 0.075, 0.211);
        shape(body, shoes, side * 0.14, 0.201, 0.015, 0.101, 0.065, 0.131);
    }

    const head = pivot(body, 'StudentHead', 0, 2.10);
    profile(head, skin, 0, 0, 0, 0.86, [
        [0, -0.29], [0.119, -0.28], [0.19, -0.246], [0.252, -0.17],
        [0.291, -0.065], [0.303, 0.065], [0.282, 0.177], [0.21, 0.258], [0, 0.29]
    ]);
    // The front edge slopes across the forehead, with a short back and sides.
    const hairGeometry = new THREE.SphereGeometry(1, 48, 24, 0, Math.PI * 2, 0, Math.PI / 2);
    const hairPositions = hairGeometry.attributes.position;
    for (let index = 0; index < hairPositions.count; index++) {
        const x = hairPositions.getX(index);
        const z = hairPositions.getZ(index);
        const azimuth = Math.atan2(x, z);
        const front = Math.max(0, Math.cos(azimuth));
        const sweep = 0.17 * Math.sin(azimuth) * front;
        const hairline = 1.86 - 0.60 * front + sweep;
        const latitude = Math.acos(Math.min(1, hairPositions.getY(index))) / (Math.PI / 2) * hairline;
        const fullness = 1 + 0.045 * Math.sin(azimuth - 0.7);
        hairPositions.setXYZ(index,
            0.322 * fullness * Math.sin(latitude) * Math.sin(azimuth),
            0.083 + 0.292 * Math.cos(latitude),
            -0.016 + 0.271 * Math.sin(latitude) * Math.cos(azimuth));
    }
    hairGeometry.computeVertexNormals();
    head.add(new THREE.Mesh(hairGeometry, hair));

    // Wide, tapered sections follow the same sweep from the part to the fringe.
    // Their shallow front-to-back depth keeps the strands from looking curled.
    const fringe = material(0x302724);
    for (const [x, y, z, width, thickness, depth, angle] of [
        [-0.086, 0.282, 0.133, 0.233, 0.069, 0.112, 0.36],
        [-0.074, 0.228, 0.188, 0.224, 0.064, 0.088, 0.45],
        [-0.111, 0.178, 0.200, 0.164, 0.047, 0.064, 0.52],
        [0.203, 0.213, 0.153, 0.127, 0.059, 0.100, -0.83]
    ]) {
        shape(head, fringe, x, y, z, width, thickness, depth).rotation.z = angle;
    }
    const earShade = material(0xd79671);
    const pupil = material(0x1c1513);
    for (const side of [-1, 1]) {
        shape(head, skin, side * 0.280, -0.043, 0.014, 0.058, 0.083, 0.061);
        shape(head, earShade, side * 0.307, -0.043, 0.059, 0.026, 0.050, 0.016);
        shape(head, shoes, side * 0.109, 0.008, 0.224, 0.074, 0.069, 0.031);
        shape(head, eyes, side * 0.108, 0.008, 0.247, 0.050, 0.056, 0.020);
        shape(head, pupil, side * 0.108, 0.007, 0.265, 0.030, 0.037, 0.009);
        shape(head, shoes, side * 0.108 - 0.015, 0.030, 0.275, 0.013, 0.013, 0.004);
        shape(head, hair, side * 0.108, 0.110, 0.227, 0.069, 0.019, 0.016).rotation.z = side * -0.16;
    }
    shape(head, skin, 0, -0.075, 0.242, 0.049, 0.049, 0.048);

    const smile = new THREE.Shape();
    smile.moveTo(-0.085, -0.151);
    smile.quadraticCurveTo(0, -0.182, 0.085, -0.151);
    smile.quadraticCurveTo(0.067, -0.224, 0, -0.226);
    smile.quadraticCurveTo(-0.067, -0.224, -0.085, -0.151);
    const mouth = new THREE.Mesh(new THREE.ShapeGeometry(smile), material(0x512722));
    mouth.position.z = 0.202;
    head.add(mouth);
    shape(head, shoes, 0, -0.176, 0.203, 0.050, 0.011, 0.005);

    function arm(side, name) {
        const shoulder = pivot(body, name, 0.266 * side, 1.614);
        profile(shoulder, shirt, 0, 0, 0, 1.12, [
            [0, -0.166], [0.086, -0.166], [0.094, -0.149],
            [0.101, -0.084], [0.104, -0.035], [0.096, 0.006],
            [0.076, 0.033], [0, 0.048]
        ]);
        // Skin one continuous mesh across the elbow so it bends without a seam.
        const armGeometry = new THREE.LatheGeometry([
            [0, -0.616], [0.031, -0.609], [0.046, -0.588], [0.050, -0.563],
            [0.049, -0.532], [0.039, -0.500], [0.044, -0.467], [0.054, -0.419],
            [0.060, -0.372], [0.060, -0.330], [0.059, -0.290], [0.062, -0.252],
            [0.068, -0.204], [0.070, -0.142], [0, -0.142]
        ].map(([radius, height]) => new THREE.Vector2(radius, height)), 32);
        const positions = armGeometry.attributes.position;
        const joints = [];
        const weights = [];
        for (let index = 0; index < positions.count; index++) {
            const height = positions.getY(index);
            const lowerArmWeight = THREE.MathUtils.smoothstep(-height, 0.252, 0.330);
            positions.setZ(index, positions.getZ(index) * (height < -0.50 ? 0.70 : 0.94));
            joints.push(0, 1, 0, 0);
            weights.push(1 - lowerArmWeight, lowerArmWeight, 0, 0);
        }
        armGeometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(joints, 4));
        armGeometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(weights, 4));
        armGeometry.computeVertexNormals();

        const upperArm = new THREE.Bone();
        const elbow = new THREE.Bone();
        elbow.name = name + 'Elbow';
        elbow.position.y = -0.29;
        upperArm.add(elbow);
        const armMesh = new THREE.SkinnedMesh(armGeometry, skin);
        armMesh.add(upperArm);
        shoulder.add(armMesh);
        armMesh.bind(new THREE.Skeleton([upperArm, elbow]));
        armMesh.frustumCulled = false;

        if ((side === -1 && gesture === 'point') || (side === 1 && gesture === 'thumbs-up')) {
            const pointing = gesture === 'point';
            shape(elbow, skin, pointing ? 0 : 0.047, pointing ? -0.334 : -0.244, 0.015,
                0.021, 0.061, 0.022).rotation.z = pointing ? 0 : -0.72;
        }
    }

    arm(-1, 'StudentLeftArm');
    body.getObjectByName('StudentLeftArm').rotation.z = -0.17;
    arm(1, 'StudentRightArm');

    const label = document.createElement('canvas');
    label.width = 512;
    label.height = 192;
    const ink = label.getContext('2d');
    ink.textAlign = 'center';
    ink.font = '900 78px Georgia, serif';
    ink.fillStyle = '#fff';
    ink.fillText('REPUBLIC', 256, 87);
    ink.font = '900 55px Georgia, serif';
    ink.fillStyle = '#a9ea4b';
    ink.fillText('POLYTECHNIC', 256, 151);
    const texture = new THREE.CanvasTexture(label);
    texture.colorSpace = THREE.SRGBColorSpace;
    const print = new THREE.Mesh(new THREE.PlaneGeometry(0.48, 0.18),
        new THREE.MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false }));
    print.position.set(0, 1.52, 0.226);
    body.add(print);

    const times = [0, 0.3, 0.53, 0.76, 1, 1.28];
    function turn(name, x, angles) {
        const values = angles.flatMap(z => new THREE.Quaternion()
            .setFromEuler(new THREE.Euler(x, 0, z)).toArray());
        return new THREE.QuaternionKeyframeTrack(name + '.quaternion', times, values);
    }

    const shoulderAngles = {
        wave: [0.17, 1.37, 1.37, 1.37, 1.37, 0.17],
        point: [0.17, 1.79, 1.79, 1.79, 1.79, 0.17],
        'thumbs-up': [0.17, 0.77, 0.77, 0.77, 0.77, 0.17]
    };
    const elbowAngles = {
        wave: [0, 0.9, 1.52, 0.9, 1.52, 0],
        point: [0, 0.12, 0.12, 0.12, 0.12, 0],
        'thumbs-up': [0, 2.52, 2.45, 2.52, 2.45, 0]
    };

    const pointing = gesture === 'point';
    const activeArm = pointing ? 'StudentLeftArm' : 'StudentRightArm';
    const direction = pointing ? -1 : 1;
    const tracks = [
        turn(activeArm, 0, shoulderAngles[gesture].map(angle => angle * direction)),
        turn(activeArm + 'Elbow', 0, elbowAngles[gesture].map(angle => angle * direction)),
        turn('StudentHead', 0, [0, -0.09, -0.05, -0.09, -0.05, 0])
    ];
    return { scene, animations: [new THREE.AnimationClip(gesture, -1, tracks)] };
}
