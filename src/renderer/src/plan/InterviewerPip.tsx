import { useEffect, useRef, useState, type CSSProperties, type JSX } from 'react'
import { Pip, type PipState } from '../components/Pip'
import { useVoice } from '../voice/voice'

type Mood = { state?: PipState; look?: number; line: string; tone: 'idle' | 'listen' | 'write' | 'think' | 'hello' }

/**
 * Pip, the interviewer, sitting with the person: it watches them type, leans in while they talk, notes it
 * down when they pause, waits while they think, and works while it reads the answer. One glance says whose
 * turn it is.
 */
export function InterviewerPip({ owner, pending, doing, draft, asked, ended, options }: { owner: string; pending: boolean; doing: string; draft: string; /** How many questions so far: a new one gets a wave. */ asked: number; ended: boolean; /** There are cards to pick from. */ options: boolean }): JSX.Element {
  const v = useVoice()
  const voiceOn = v.owner === owner && ['listening', 'hearing', 'writing', 'loading'].includes(v.phase)

  // Typing: Pip looks at the box while keys are going, and a moment after.
  const [typing, setTyping] = useState(false)
  const first = useRef(true)
  useEffect(() => {
    if (first.current) {
      first.current = false
      return
    }
    if (!draft) return setTyping(false)
    setTyping(true)
    const t = setTimeout(() => setTyping(false), 1400)
    return () => clearTimeout(t)
  }, [draft])

  // A new question: a short wave.
  const [hello, setHello] = useState(false)
  const seen = useRef(asked)
  useEffect(() => {
    if (asked <= seen.current) return
    seen.current = asked
    setHello(true)
    const t = setTimeout(() => setHello(false), 1600)
    return () => clearTimeout(t)
  }, [asked])

  const mood: Mood = ended
    ? { state: 'jumping', line: 'All written down', tone: 'hello' }
    : pending
      ? { state: 'review', line: doing.length > 26 ? 'Thinking' : doing || 'Thinking', tone: 'think' }
      : voiceOn && v.phase === 'loading'
        ? { state: 'idle', line: 'Getting ready to listen…', tone: 'listen' }
        : voiceOn && v.phase === 'hearing'
          ? { look: 100, line: 'Listening…', tone: 'listen' }
          : voiceOn && v.phase === 'writing'
            ? { state: 'working', line: 'Noting it down…', tone: 'write' }
            : voiceOn
              ? { state: 'waiting', line: 'Go on, I am listening', tone: 'listen' }
              : typing
                ? { look: 112, line: 'Reading as you type', tone: 'listen' }
                : hello
                  ? { state: 'waving', line: 'Your turn', tone: 'hello' }
                  : { state: 'idle', line: draft.trim() ? 'Send it when you are ready' : options ? 'Your turn: pick one, type, or talk' : 'Your turn: type or talk', tone: 'idle' }

  const lv = voiceOn && v.phase === 'hearing' ? v.level : 0
  return (
    <div className={`ipip ipip-${mood.tone}`} role="status" aria-live="polite" style={{ '--lv': lv.toFixed(2) } as CSSProperties}>
      <span className="ipip-body">
        {mood.tone === 'listen' && voiceOn && (
          <span className="ipip-waves" aria-hidden="true">
            <i />
            <i />
          </span>
        )}
        <Pip key={`${mood.state ?? 'look'}${mood.look ?? ''}`} state={mood.state} look={mood.look} size={58} hd title={`Pip: ${mood.line}`} />
      </span>
      <span key={mood.line} className="ipip-line">
        {mood.line}
        {mood.tone === 'think' || mood.tone === 'write' ? (
          <span className="ipip-dots" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
        ) : null}
      </span>
    </div>
  )
}
