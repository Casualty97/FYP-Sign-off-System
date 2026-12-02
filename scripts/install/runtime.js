// Owner: Role 3, Jun Kai.
// The Node.js and MySQL versions the offline package carries (scripts/install/build-package.js). Node.js is checked
// against the SHASUMS256.txt of nodejs.org. MySQL is checked against the sha256 pinned here: when the version
// changes, compare the md5 the build prints with the one on Oracle's download page, then pin the new sha256.
// Node.js stays on the major version in .nvmrc (a unit test checks that).
// Python runs Ryan's Bluetooth scanner (backend/features/assets/scanner.py). It is the embeddable Python for Windows
// from python.org, checked against the sha256 python.org publishes for that file, with bleak and what bleak needs on
// Windows unpacked into it. Every wheel is checked against the sha256 PyPI publishes. bleak stays on the version in
// backend/features/assets/requirements.txt (the build and a unit test check that). The winrt parts stay on 3.2.1,
// the ones bleak 2.1.1 was made for: 4.x is a later redesign.
// <Jun Kai start>
module.exports = {
    node: { version: '22.23.5' },
    // sha256 of mysql-8.4.11-winx64.zip from cdn.mysql.com (first CI build, 26 Nov 2026; md5 2e833921898a9a030ea6bfe81bd811bc)
    mysql: { version: '8.4.11', sha256: 'a492371d687d2bab088b0062581144a0044b8964baefdf4faa579292b423d25c' },
    // python-3.13.17-embed-amd64.zip: 3.13.17 is the last 3.13 with a Windows build (python.org, 21 Oct 2026)
    python: {
        version: '3.13.17',
        sha256: '9e35319bffedab8b36ad44d8f377cb4f1733bcec257a0b6d04d94f01486ddb38',
        // https://files.pythonhosted.org/packages/<at>/<file>
        wheels: [
            { file: 'bleak-2.1.1-py3-none-any.whl', at: '99/fe/22aec895f040c1e457d6e6fcc79286fbb17d54602600ab2a58837bec7be1', sha256: '61ac1925073b580c896a92a8c404088c5e5ec9dc3c5bd6fc17554a15779d83de' },
            { file: 'typing_extensions-4.16.0-py3-none-any.whl', at: '49/d3/b8441a820a491ddfc024b0b0cf0393375b75ea13866d9c66727e54c2fc80', sha256: '481caa481374e813c1b176ada14e97f1f67a4539ce9cfeb3f350d78d6370c2e8' },
            { file: 'winrt_runtime-3.2.1-cp313-cp313-win_amd64.whl', at: 'aa/24/2b6e536ca7745d788dfd17a2ec376fa03a8c7116dc638bb39b035635484f', sha256: '3c1fdcaeedeb2920dc3b9039db64089a6093cad2be56a3e64acc938849245a6d' },
            { file: 'winrt_windows_devices_bluetooth_advertisement-3.2.1-cp313-cp313-win_amd64.whl', at: '86/83/503cf815d84c5ba8c8bc61480f32e55579ebf76630163405f7df39aa297b', sha256: 'b66410c04b8dae634a7e4b615c3b7f8adda9c7d4d6902bcad5b253da1a684943' },
            { file: 'winrt_windows_devices_bluetooth_genericattributeprofile-3.2.1-cp313-cp313-win_amd64.whl', at: '5b/3b/eb9d99b82a36002d7885206d00ea34f4a23db69c16c94816434ded728fa3', sha256: '8d8d89f01e9b6931fb48217847caac3227a0aeb38a5b7782af71c2e7b262ec30' },
            { file: 'winrt_windows_devices_bluetooth-3.2.1-cp313-cp313-win_amd64.whl', at: '05/6d/f60588846a065e69a2ec5e67c5f85eb45cb7edef2ee8974cd52fa8504de6', sha256: '6703dfbe444ee22426738830fb305c96a728ea9ccce905acfdf811d81045fdb3' },
            { file: 'winrt_windows_devices_enumeration-3.2.1-cp313-cp313-win_amd64.whl', at: '70/de/f30daaaa0e6f4edb6bd7ddb3e058bd453c9ad90c032a4545c4d4639338aa', sha256: '6ca40d334734829e178ad46375275c4f7b5d6d2d4fc2e8879690452cbfb36015' },
            { file: 'winrt_windows_devices_radios-3.2.1-cp313-cp313-win_amd64.whl', at: '39/c1/24cec0cc228642554b48d436a7617d7162fb952919c55fc26e2d99c310bd', sha256: 'bf1a975f46a2aa271ffea1340be0c7e64985050d07433e701343dddc22a72290' },
            { file: 'winrt_windows_foundation_collections-3.2.1-cp313-cp313-win_amd64.whl', at: '94/93/4f75fd6a4c96f1e9bee198c5dc9a9b57e87a9c38117e1b5e423401886353', sha256: '5e12a6e75036ee90484c33e204b85fb6785fcc9e7c8066ad65097301f48cdd10' },
            { file: 'winrt_windows_foundation-3.2.1-cp313-cp313-win_amd64.whl', at: 'ba/7f/8d5108461351d4f6017f550af8874e90c14007f9122fa2eab9f9e0e9b4e1', sha256: '6e98617c1e46665c7a56ce3f5d28e252798416d1ebfee3201267a644a4e3c479' },
            { file: 'winrt_windows_storage_streams-3.2.1-cp313-cp313-win_amd64.whl', at: '15/59/601724453b885265c7779d5f8025b043a68447cbc64ceb9149d674d5b724', sha256: '202c5875606398b8bfaa2a290831458bb55f2196a39c1d4e5fa88a03d65ef915' },
        ],
    },
};
// <Jun Kai end>
