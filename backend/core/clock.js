// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// A time of day in the texts the server writes (incidents, History, checks): "9:48 am" in Singapore time, the way the admin
// pages write it. Before 26 December 2026 these texts said 09:48, so older saved incidents still do.
const clock = (at) => new Date(at).toLocaleTimeString('en-SG', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Singapore' });

module.exports = { clock };
// <Jun Kai end>
