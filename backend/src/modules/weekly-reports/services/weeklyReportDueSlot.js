// Use the same matcher as the installed node-cron 3 scheduler, including its
// weekday, timezone and six-field expression semantics.
const TimeMatcher = require('node-cron/src/time-matcher');

function latestDueSlot(expression, timezone, start, now) {
  const matcher = new TimeMatcher(expression, timezone);
  const seconds = matcher.expressions[0]
    .split(',')
    .map(Number)
    .sort((a, b) => b - a);
  for (let minute = Math.floor(+now / 60000) * 60000; minute >= +start; minute -= 60000) {
    const second = seconds.find((value) => minute + value * 1000 <= +now);
    if (second === undefined) continue;
    const slot = minute + second * 1000;
    if (matcher.match(new Date(slot))) return slot;
  }
  return null;
}

module.exports = { latestDueSlot };
