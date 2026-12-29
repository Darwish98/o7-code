import { useRef, useState, type JSX } from 'react'
import type { LaunchStory } from '../../../shared/launch'
import { Icon } from '../components/Icon'
import { keep, kept, keptAt, shrink } from './keep'
import { Maker } from './Maker'

/**
 * The picture a launch is shared with, designed by an agent around a real picture of the app. The person can take that
 * one themself, or choose a file; without one, Agent Ship opens the app and takes it.
 */
export function SharePicture({ projectId, story, onSnap }: { projectId: string; story: LaunchStory; onSnap: () => void }): JSX.Element {
  const file = useRef<HTMLInputElement>(null)
  const [shot, setShot] = useState(() => kept(projectId, 'shot'))
  const [error, setError] = useState('')
  // One taken after the picture was designed is most likely meant for it.
  const [at, setAt] = useState(() => keptAt(projectId, 'shot'))

  const put = (value: string): void => {
    keep(projectId, 'shot', value)
    setShot(value)
    setAt(keptAt(projectId, 'shot'))
  }
  const pick = (f: File | undefined): void => {
    if (!f) return
    setError('')
    const r = new FileReader()
    r.onload = () =>
      void shrink(String(r.result))
        .then(put)
        .catch(() => setError('That picture could not be read.'))
    r.readAsDataURL(f)
  }

  return (
    <div className="lh-card">
      <Maker
        kind="picture"
        projectId={projectId}
        story={story}
        wish={shot ? 'Use my new picture of the app' : undefined}
        wishFrom={at}
        empty={
          shot ? (
            <img className="lf-shot" src={shot} alt="Your picture of the app" />
          ) : (
            <div className="lf-none">
              <span className="lf-play">
                <Icon name="camera" size={22} />
              </span>
              <h3>A picture to share</h3>
              <p>Designed by an agent, around your real app</p>
            </div>
          )
        }
        tools={
          <>
            <button type="button" className="btn" onClick={onSnap} title="Open your app, and press the camera when it looks its best">
              <Icon name="camera" size={14} /> {shot ? 'Retake' : 'Picture of the app'}
            </button>
            {shot ? (
              <button type="button" className="btn btn-ghost btn-icon" onClick={() => put('')} aria-label="Take the picture off" title="Take the picture off">
                <Icon name="x" size={14} />
              </button>
            ) : (
              <button type="button" className="btn btn-ghost btn-icon" onClick={() => file.current?.click()} aria-label="Use a picture from this computer" title="Use a picture from this computer">
                <Icon name="folder" size={14} />
              </button>
            )}
          </>
        }
      />
      <input
        ref={file}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        hidden
        onChange={(e) => {
          pick(e.target.files?.[0])
          e.target.value = ''
        }}
      />
      {error && (
        <p className="lh-error" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}
