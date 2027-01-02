// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// How wide the page draws a text: every letter of Segoe UI, as measured in the browser, in thousandths of the size of the font.
// A mean width for all letters let a note through that the page then cut.
const LETTERS = ' abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789,:"▲▼';
const WIDE = {
    400: '274 509 588 462 589 523 313 589 566 242 242 497 242 861 566 586 588 589 348 424 339 566 479 723 459 484 452 645 573 619 701 506 488 686 710 266 357 580 471 898 748 754 560 754 598 531 524 687 621 934 590 553 570 539 539 539 539 539 539 539 539 539 539 217 217 392 861 861'.split(' '),
    750: '276 538 620 480 619 541 383 619 602 284 284 559 284 916 605 611 620 619 398 440 389 605 542 797 552 538 479 703 641 624 737 532 520 711 766 317 445 649 511 957 790 758 614 758 653 561 586 723 667 1005 655 607 607 575 575 575 575 575 575 575 575 575 575 271 271 493 861 861'.split(' ')
};
const textWidth = (text, weight, size) => [...text.replaceAll('\u00a0', ' ')].reduce((sum, letter) => sum + (Number(WIDE[weight][LETTERS.indexOf(letter)]) || 539), 0) * size / 1000;
// how many lines a text takes in this width, broken only at its spaces. bold: how many of its first letters are bold
const linesOf = (text, width, bold = 0) => {
    let at = 0, lines = 1, used = 0;
    for (const part of text.split(' ')) {
        const wide = textWidth(part, at < bold ? 750 : 400, 12.5), space = textWidth(' ', 400, 12.5);
        at += part.length + 1;
        if (used && used + space + wide > width) { lines += 1; used = wide; } else used += (used ? space : 0) + wide;
    }
    return lines;
};
// for a page without a browser: the pen that dashboardWidgets.js measures with
const pen = () => ({ font: '', measureText(text) { const [weight, size] = this.font.split(' '); return { width: textWidth(text, weight, parseFloat(size)) }; } });
module.exports = { textWidth, linesOf, pen };
// <Jun Kai end>
