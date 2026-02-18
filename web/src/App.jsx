import { useEffect, useMemo, useRef, useState } from 'react'
import './App.css'

function fmtDur(s) {
  if (!s) return ''
  const m = Math.floor(s / 60)
  const ss = s % 60
  return `${m}:${String(ss).padStart(2, '0')}`
}

function App() {
  const [url, setUrl] = useState('')
  const [quality, setQuality] = useState('720p')
  const [format, setFormat] = useState('mp4')

  const [info, setInfo] = useState(null)
  const [status, setStatus] = useState(null)
  const [progress, setProgress] = useState({ show: false, pct: 0, label: 'DOWNLOADING' })
  const [loading, setLoading] = useState(false)
  const [jobId, setJobId] = useState(null)

  const pollRef = useRef(null)
  const rafRef = useRef(null)
  const mouseRef = useRef({ mx: 0, my: 0, rx: 0, ry: 0 })

  const badges = useMemo(() => {
    const qs = info?.formats ?? []
    return [...qs, 'MP3']
  }, [info])

  useEffect(() => {
    const onMove = (e) => {
      mouseRef.current.mx = e.clientX
      mouseRef.current.my = e.clientY
      const cur = document.getElementById('cursor')
      if (cur) {
        cur.style.left = `${mouseRef.current.mx}px`
        cur.style.top = `${mouseRef.current.my}px`
      }
    }

    const animRing = () => {
      const ring = document.getElementById('cursor-ring')
      if (ring) {
        const s = mouseRef.current
        s.rx += (s.mx - s.rx) * 0.12
        s.ry += (s.my - s.ry) * 0.12
        ring.style.left = `${s.rx}px`
        ring.style.top = `${s.ry}px`
      }
      rafRef.current = window.requestAnimationFrame(animRing)
    }

    document.addEventListener('mousemove', onMove)
    rafRef.current = window.requestAnimationFrame(animRing)

    return () => {
      if (pollRef.current) window.clearTimeout(pollRef.current)
      document.removeEventListener('mousemove', onMove)
      if (rafRef.current) window.cancelAnimationFrame(rafRef.current)
    }
  }, [])

  function clearAll() {
    setUrl('')
    setInfo(null)
    setStatus(null)
    setProgress({ show: false, pct: 0, label: 'DOWNLOADING' })
    setJobId(null)
    setLoading(false)
    if (pollRef.current) window.clearTimeout(pollRef.current)
  }

  async function fetchInfo() {
    const u = url.trim()
    if (!u) {
      setStatus({ type: 'error', msg: 'Please enter a YouTube URL first.' })
      return
    }

    setStatus(null)
    setInfo(null)

    try {
      const res = await fetch('/info', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: u }),
      })

      const d = await res.json()
      if (!res.ok) {
        setStatus({ type: 'error', msg: d.error || 'Error fetching info.' })
        return
      }

      const formats = d.formats || ['720p', '360p']
      setInfo({
        title: d.title || 'Unknown',
        channel: d.channel || '',
        duration: d.duration || 0,
        thumbnail: d.thumbnail || '',
        formats,
      })

      if (!formats.includes(quality)) {
        setQuality(formats[0] || '720p')
      }
    } catch {
      setStatus({ type: 'error', msg: 'Cannot reach server — is Flask running on :5001?' })
    }
  }

  async function pollStatus(nextJobId) {
    const jid = nextJobId || jobId
    if (!jid) return

    try {
      const res = await fetch(`/status/${jid}`)
      const d = await res.json()

      if (d.status === 'downloading') {
        setProgress({ show: true, pct: d.progress ?? 0, label: 'DOWNLOADING…' })
        pollRef.current = window.setTimeout(() => pollStatus(jid), 700)
      } else if (d.status === 'processing') {
        setProgress({ show: true, pct: 99, label: 'PROCESSING…' })
        pollRef.current = window.setTimeout(() => pollStatus(jid), 700)
      } else if (d.status === 'done') {
        setProgress({ show: true, pct: 100, label: 'COMPLETE' })
        setLoading(false)
        setStatus({
          type: 'success',
          msg: '✓ Download complete!',
          link: { href: `/file/${encodeURIComponent(d.filename)}`, label: `↓ Save "${d.title || 'Video'}"` },
        })
        window.setTimeout(() => setProgress((p) => ({ ...p, show: false })), 1800)
      } else if (d.status === 'error') {
        setLoading(false)
        setProgress({ show: false, pct: 0, label: 'DOWNLOADING' })
        setStatus({ type: 'error', msg: `✗ ${d.error || 'Unknown error.'}` })
      } else {
        setProgress({ show: true, pct: 0, label: 'PENDING…' })
        pollRef.current = window.setTimeout(() => pollStatus(jid), 900)
      }
    } catch {
      setLoading(false)
      setProgress({ show: false, pct: 0, label: 'DOWNLOADING' })
      setStatus({ type: 'error', msg: 'Lost connection to server.' })
    }
  }

  async function startDownload() {
    const u = url.trim()
    if (!u) {
      setStatus({ type: 'error', msg: 'Please enter a YouTube URL.' })
      return
    }

    if (pollRef.current) window.clearTimeout(pollRef.current)
    setStatus(null)
    setProgress({ show: true, pct: 0, label: 'QUEUEING…' })
    setLoading(true)

    try {
      const res = await fetch('/download', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: u, quality, format }),
      })
      const d = await res.json()
      if (!res.ok) {
        setLoading(false)
        setProgress({ show: false, pct: 0, label: 'DOWNLOADING' })
        setStatus({ type: 'error', msg: d.error || 'Download failed.' })
        return
      }
      setJobId(d.job_id)
      pollStatus(d.job_id)
    } catch {
      setLoading(false)
      setProgress({ show: false, pct: 0, label: 'DOWNLOADING' })
      setStatus({ type: 'error', msg: 'Cannot reach server — is Flask running on :5001?' })
    }
  }

  return (
    <>
      <div id="cursor" />
      <div id="cursor-ring" />
      <div className="blobs">
        <div className="blob blob-1" />
        <div className="blob blob-2" />
        <div className="blob blob-3" />
      </div>
      <div className="grid-lines" />

      <div className="page">
        <header>
          <p className="eyebrow">// Local — Personal Use Only</p>
          <h1 className="hero-title">
            <span className="line line-1">VID</span>
            <span className="line line-2">PULL</span>
          </h1>
          <p className="hero-sub">YT-DLP POWERED — RUNS ON LOCALHOST:5001</p>
        </header>

        <div className="card">
          <div className="field-label">YouTube URL</div>
          <div className="url-wrap">
            <input
              className="url-input"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              type="text"
              placeholder="https://youtube.com/watch?v=..."
              autoComplete="off"
              spellCheck={false}
              onKeyDown={(e) => {
                if (e.key === 'Enter') startDownload()
              }}
            />
            <button className="url-clear" onClick={clearAll} aria-label="Clear">
              ✕
            </button>
          </div>

          <div className="options-row">
            <div>
              <div className="field-label">Quality</div>
              <div className="select-wrap">
                <select value={quality} onChange={(e) => setQuality(e.target.value)}>
                  {(info?.formats?.length ? info.formats : ['720p', '1080p', '360p']).map((q) => (
                    <option key={q} value={q}>
                      {q === '1080p' ? '1080p — Full HD' : q === '720p' ? '720p — HD' : q === '360p' ? '360p — SD' : q}
                    </option>
                  ))}
                  <option value="audio">Audio — MP3</option>
                </select>
                <div className="select-arrow">
                  <svg width="12" height="7" viewBox="0 0 12 7" fill="none">
                    <path d="M1 1l5 5 5-5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                  </svg>
                </div>
              </div>
            </div>
            <div>
              <div className="field-label">Format</div>
              <div className="select-wrap">
                <select value={format} onChange={(e) => setFormat(e.target.value)}>
                  <option value="mp4">MP4</option>
                  <option value="webm">WebM</option>
                </select>
                <div className="select-arrow">
                  <svg width="12" height="7" viewBox="0 0 12 7" fill="none">
                    <path d="M1 1l5 5 5-5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                  </svg>
                </div>
              </div>
            </div>
          </div>

          <div id="info-panel" className={info ? 'show' : ''}>
            <img id="info-thumb" src={info?.thumbnail || ''} alt="thumb" />
            <div className="info-text">
              <div className="info-title-text" id="info-title">
                {info?.title || '—'}
              </div>
              <div className="info-meta-row" id="info-meta">
                {info ? `${info.channel || ''}${info.duration ? ` · ${fmtDur(info.duration)}` : ''}` : '—'}
              </div>
              <div className="badges" id="info-badges">
                {badges.map((b) => (
                  <span key={b} className={b === 'MP3' ? 'badge audio' : 'badge'}>
                    {b}
                  </span>
                ))}
              </div>
            </div>
          </div>

          <div id="status-msg" className={status ? `show ${status.type}` : ''}>
            {status ? (
              <div>
                <div>{status.msg}</div>
                {status.link ? (
                  <a className="dl-link" href={status.link.href}>
                    {status.link.label}
                  </a>
                ) : null}
              </div>
            ) : null}
          </div>

          <div id="progress-wrap" className={progress.show ? 'show' : ''}>
            <div className="prog-header">
              <span className="prog-label" id="prog-label">
                {progress.label}
              </span>
              <span id="prog-pct">{progress.pct}%</span>
            </div>
            <div className="prog-track">
              <div className={`prog-fill ${progress.pct > 0 && progress.pct < 100 ? 'active' : ''}`} style={{ width: `${progress.pct}%` }} />
            </div>
          </div>

          <div className="btns-row">
            <button className="btn-info" onClick={fetchInfo}>
              <span>Fetch Info</span>
            </button>
            <button className={`btn-dl ${loading ? '' : ''}`} disabled={loading} onClick={startDownload}>
              <div className="btn-inner" id="dl-inner">
                {loading ? (
                  <>
                    <div className="spin" /> Working…
                  </>
                ) : (
                  <>
                    <svg width="17" height="17" viewBox="0 0 24 24" fill="none">
                      <path
                        d="M12 3v13m0 0l-5-5m5 5l5-5M3 18v2a1 1 0 001 1h16a1 1 0 001-1v-2"
                        stroke="currentColor"
                        strokeWidth="2.3"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                    Download
                  </>
                )}
              </div>
            </button>
          </div>
        </div>

        <div className="features">
          <span className="feat-tag">NO WATERMARK</span>
          <span className="feat-tag">1080P SUPPORT</span>
          <span className="feat-tag">MP3 AUDIO</span>
          <span className="feat-tag">BACKGROUND THREAD</span>
          <span className="feat-tag">AUTO-CLEAN 2H</span>
          <span className="feat-tag">RATE LIMITED</span>
        </div>

        <div className="disclaimer">
          <strong>⚠ Legal Notice:</strong> Downloading YouTube videos may violate{' '}
          <a href="https://www.youtube.com/t/terms" target="_blank" rel="noreferrer" style={{ color: 'inherit', textDecoration: 'underline' }}>
            YouTube&apos;s Terms of Service
          </a>
          . Use only for <strong>personal educational purposes</strong>, your own videos, or public-domain content. Do <em>not</em> deploy publicly or use for
          copyrighted material without permission.
        </div>
      </div>
    </>
  )
}

export default App
