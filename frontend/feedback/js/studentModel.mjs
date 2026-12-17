// Original stylized RP student guide. All geometry and animations render locally.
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
        [0.37, 1.60], [0.34, 1.69], [0.25, 1.73], [0.115, 1.75], [0, 1.75]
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
    const hairShade = material(0x2c2422);
    shape(head, hair, 0, 0.126, -0.085, 0.306, 0.226, 0.201);
    for (const [x, y, z, width, height, tilt] of [
        [-0.202, 0.16, 0.103, 0.109, 0.136, -0.48],
        [-0.135, 0.235, 0.133, 0.133, 0.124, -0.61],
        [-0.035, 0.264, 0.144, 0.145, 0.123, -0.55],
        [0.079, 0.274, 0.105, 0.145, 0.115, -0.42],
        [0.189, 0.211, 0.092, 0.109, 0.109, 0.42],
        [0.258, 0.129, 0.015, 0.061, 0.124, 0.20]
    ]) {
        shape(head, x < 0.10 ? hairShade : hair, x, y, z, width, height, 0.125).rotation.z = tilt;
    }
    const earShade = material(0xc68160);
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
        const shoulder = pivot(body, name, 0.29 * side, 1.67);
        profile(shoulder, shirt, 0, 0, 0, 1.12, [
            [0, -0.174], [0.095, -0.174], [0.105, -0.150],
            [0.119, -0.045], [0.112, 0.024], [0, 0.065]
        ]);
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
