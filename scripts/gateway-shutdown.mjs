// Windows terminates child.kill() immediately. Give the isolated Gateway a
// normal shutdown event so it can release its plugin lease before a restart.
process.once('disconnect', () => process.emit('SIGTERM', 'SIGTERM'));
