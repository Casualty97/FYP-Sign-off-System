// Original low-poly RP student guide. All geometry and animations render locally.
export function createStudentModel(THREE, gesture) {
    const scene = new THREE.Group();
    const body = new THREE.Group();
    scene.add(body);

    const material = color => new THREE.MeshStandardMaterial({ color, roughness: 0.85 });
    const skin = material(0xe6a272);
    const hair = material(0x211a19);
    const shirt = material(0x191b1a);
    const trousers = material(0x343332);
    const shoes = material(0xf3f0e9);
    const eyes = material(0x442c22);
    const sphere = new THREE.SphereGeometry(1, 24, 16);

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

    shape(body, shirt, 0, 1.44, 0, 0.35, 0.43, 0.19);
    shape(body, skin, 0, 1.84, 0, 0.105, 0.13, 0.10);
    for (const side of [-1, 1]) {
        shape(body, trousers, side * 0.15, 0.63, 0, 0.145, 0.47, 0.145);
        shape(body, shoes, side * 0.15, 0.16, 0.08, 0.146, 0.095, 0.235);
    }

    const head = pivot(body, 'StudentHead', 0, 2.10);
    shape(head, skin, 0, 0, 0, 0.30, 0.32, 0.245);
    shape(head, hair, 0, 0.17, -0.055, 0.316, 0.205, 0.244);
    for (const [x, tilt] of [[-0.16, -0.45], [-0.04, -0.3], [0.10, 0.35]]) {
        shape(head, hair, x, 0.22, 0.147, 0.138, 0.105, 0.107).rotation.z = tilt;
    }
    for (const side of [-1, 1]) {
        shape(head, skin, side * 0.285, -0.025, 0, 0.065, 0.09, 0.06);
        shape(head, shoes, side * 0.105, 0.025, 0.217, 0.065, 0.075, 0.034);
        shape(head, eyes, side * 0.105, 0.025, 0.245, 0.040, 0.053, 0.017);
        shape(head, shoes, side * 0.105 - 0.013, 0.045, 0.260, 0.012, 0.012, 0.006);
        shape(head, hair, side * 0.105, 0.124, 0.218, 0.066, 0.017, 0.015).rotation.z = side * -0.14;
    }
    shape(head, skin, 0, -0.055, 0.236, 0.047, 0.053, 0.043);
    shape(head, eyes, 0, -0.126, 0.218, 0.078, 0.033, 0.023);
    shape(head, shoes, 0, -0.118, 0.237, 0.062, 0.013, 0.006);

    function arm(side, name) {
        const shoulder = pivot(body, name, 0.29 * side, 1.67);
        shape(shoulder, shirt, 0, -0.096, 0, 0.123, 0.158, 0.13);
        shape(shoulder, skin, 0, -0.235, 0, 0.073, 0.12, 0.074);
        const elbow = pivot(shoulder, name + 'Elbow', 0, -0.29);
        shape(elbow, skin, 0, -0.106, 0, 0.068, 0.144, 0.068);
        shape(elbow, skin, 0, -0.24, 0.015, 0.079, 0.092, 0.047);
        if ((side === -1 && gesture === 'point') || (side === 1 && gesture === 'thumbs-up')) {
            const pointing = gesture === 'point';
            shape(elbow, skin, pointing ? 0 : 0.071, pointing ? -0.32 : -0.219, 0.020,
                0.028, 0.082, 0.028).rotation.z = pointing ? 0 : -0.72;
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
    const print = new THREE.Mesh(new THREE.PlaneGeometry(0.44, 0.165),
        new THREE.MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false }));
    print.position.set(0, 1.56, 0.194);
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
