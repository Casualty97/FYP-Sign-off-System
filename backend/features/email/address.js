// Owner: Role 3, Jun Kai.
// Can an email to this address ever arrive? It is asked on top of the pattern of Kiosk Settings (validationRules.emailPattern), so an
// address that nobody can reach is refused while the visitor can still correct it, for example name@gmail..com.
// The same function stands in the page of the visitors (frontend/feedback/js/config.js). tests/unit/addressCanArrive.test.js
// compares the two, and asks the mail library itself about each kind of address.
// It refuses only what never arrives, so most of it is about the part after the @:
// - two dots in a row there, or a dot at its start: the mail library finds no address in it
// - a sign that no domain can have, a part that starts or ends with "-" or has more than 63 characters
// - a last part that no domain can end with: one letter, or a digit (gmail.c, gmail.c0m, 192.168.1.1 without its brackets)
// - before the @: a dot at the start, or one of ( ) < > , ; : \ [ ] " without quotes. The library reads two addresses in na,me@gmail.com
//   and sends the email, with the photo, to me@gmail.com, who is somebody else
// It lets through what looks odd and does arrive: two dots before the @ (some phone companies in Japan gave out such addresses), letters
// of every language, an underscore, and < > around the address or a . , ; after it, which the library leaves out by itself.
// It does not know which domains there are: name@gmial.com and name@gmail.con go through.
// <Jun Kai start>
function canArrive(address) {
    const given = String(address || '');
    if (given.length > 254) return false;
    const text = given.replace(/^<(.*)>$/, '$1').replace(/(?:\.?[,;])*\.?$/, ''), at = text.lastIndexOf('@');
    const name = text.slice(0, at), domain = text.slice(at + 1), parts = domain.split(/[.\u3002\uff0e\uff61]/), last = parts[parts.length - 1];
    if (at < 1 || name[0] === '.' || (/[\s@()<>,;:\\[\]"]/.test(name) && !/^"[^"\\]+"$/.test(name))) return false;
    if (/^\[[^\s[\]]+\]$/.test(domain)) return true; // the number of a mail server in place of its name
    const plain = (part) => !/[^!-~]/.test(part); // no letter of another language in it
    if (parts.length < 2 || (plain(last) && !/^(?:[a-z]{2,}|xn--[a-z0-9-]+)$/i.test(last))) return false;
    return parts.every((part) => /^(?:[\w-]|[^\s!-~])+$/.test(part) && !/^-|-$/.test(part) && !(plain(part) && part.length > 63));
}
// <Jun Kai end>

module.exports = { canArrive };
