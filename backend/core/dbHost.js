// Owner: Role 3, Jun Kai.
// MySQL needs the password sent with its public key when it has no cached copy of the login (the first login after
// MySQL starts, or after a password change). From mysql2 3.26 a connection without TLS only fetches that key when
// allowPublicKeyRetrieval is on. Every database connection turns it on only for a database on this PC: with no
// network in between, nobody can swap in their own key and read the password. A database on another PC needs TLS.
// <Jun Kai start>
const LOCAL_HOSTS = ['localhost', '127.0.0.1', '::1'];

// mysql2 uses localhost when no host is given
function isLocalDbHost(host) {
    return LOCAL_HOSTS.includes(String(host || 'localhost').trim().toLowerCase());
}

module.exports = { isLocalDbHost };
// <Jun Kai end>
