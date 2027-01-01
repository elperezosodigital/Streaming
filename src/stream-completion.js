'use strict';
// Content-Length lets a client finish reading before ServerResponse emits "finish".
// A last chunk already passed to the pipe must not be treated as an interruptible stream:
// the same TCP connection can already carry the next request, including an admin command.
const queued = new WeakSet();

function markBodyQueued(res) { queued.add(res); }
function mayAbortResponse(res) {
  return !res.destroyed && !res.writableEnded && !res.writableFinished && !queued.has(res);
}

module.exports = { markBodyQueued, mayAbortResponse };
