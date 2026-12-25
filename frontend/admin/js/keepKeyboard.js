// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// A button that waits for its answer is switched off, and the browser then takes the keyboard away from it. This gives it
// back once the button works again, unless the person has gone somewhere else in the meantime.
let pressedButton = null;

const nothingFocused = () => !document.activeElement || document.activeElement === document.body;

// what has the keyboard: the element itself, or the pressed button that is switched off while it waits
function keyboardHolder() {
    return nothingFocused() && pressedButton && pressedButton.disabled ? pressedButton : document.activeElement;
}

// the same button drawn again (miSet in maintenanceIncidents.js) takes the keyboard, or waits for it while it is switched off
function giveKeyboard(button) {
    if (button.disabled) pressedButton = button;
    else button.focus({ preventScroll: true });
}

document.addEventListener('click', (event) => { pressedButton = event.target.closest ? event.target.closest('button, input, select') : null; }, true);
document.addEventListener('keydown', (event) => { if (event.key === 'Tab') pressedButton = null; }, true);
document.addEventListener('focusin', (event) => { if (event.target !== pressedButton) pressedButton = null; });
new MutationObserver((changes) => {
    if (!pressedButton || pressedButton.disabled || !nothingFocused()) return;
    if (changes.some((change) => change.target === pressedButton)) giveKeyboard(pressedButton);
}).observe(document.documentElement, { attributes: true, attributeFilter: ['disabled'], subtree: true });
// <Jun Kai end>
