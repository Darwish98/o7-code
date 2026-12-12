/**
 * What a step may use, said to the agent at the end of its prompt: its dollar cap, its time, and the clock it
 * started on. A limit the agent cannot see cuts work short at random; one it can see, it plans around.
 */
export function meterLine(o: { usd: number; minutes: number; startedAt: number }): string {
  const usd = o.usd >= 10 ? `$${Math.round(o.usd)}` : `$${o.usd.toFixed(2)}`
  const at = new Date(o.startedAt)
  const clock = `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`
  return [
    `This step can spend up to ${usd} and ${Math.round(o.minutes)} minutes; it started at ${clock} local time (\`date\` shows the time now).`,
    'Use what the task needs to be done well. If you are about to run out, leave the files working and say in your reply what is left.'
  ].join(' ')
}
