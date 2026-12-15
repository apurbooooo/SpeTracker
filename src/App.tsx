import { useEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import {
  Accessibility,
  AlignLeft,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleHelp,
  Clock3,
  Command,
  Copy,
  Eye,
  FileText,
  Gauge,
  History,
  Keyboard,
  LayoutDashboard,
  LockKeyhole,
  Maximize2,
  Menu,
  Mic2,
  Minimize2,
  Moon,
  MoreHorizontal,
  Pause,
  PenLine,
  Play,
  Plus,
  Presentation,
  Radio,
  RotateCcw,
  Save,
  Search,
  Settings2,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Sun,
  TimerReset,
  Type,
  Upload,
  Volume2,
  Waves,
  X,
  Zap,
} from 'lucide-react'
import { demoTranscript, defaultSettings, sampleScripts, skippedTranscript, speechLanguageOptions } from './data'
import { formatDuration, formatWordCount, loadScripts, loadSettings, loadWorkspace, saveScripts, saveSettings, saveWorkspace } from './lib/storage'
import { canPresent, sampleDraft, selectedDraft, upsertScript, withDraft, withoutDraft } from './lib/scriptWorkspace'
import { formatTimer } from './lib/demoEngine'
import type { Script, ScriptDraft, Settings, View, Workspace } from './types'
import { usePresentationSession } from './features/presentation/usePresentationSession'
import { BrowserSpeechProvider } from './features/speech/speechProvider'
import { demoCursorAt, readingPieces, readingProgress } from './features/presentation/studioModel'

const routeMap: Record<View, string> = {
  home: '/',
  dashboard: '/dashboard',
  editor: '/editor',
  studio: '/studio',
  summary: '/summary',
  settings: '/settings',
  about: '/about',
}

function viewFromPath(pathname: string): View | 'not-found' {
  const normalizedPath = pathname.replace(/\/+$/, '') || '/'
  const match = (Object.entries(routeMap) as [View, string][]).find(([, path]) => path === normalizedPath)
  return match?.[0] ?? 'not-found'
}

type MotionProps = { reduceMotion?: boolean; delay?: number; className?: string; children: React.ReactNode }

function Reveal({ reduceMotion, delay = 0, className, children }: MotionProps) {
  return (
    <motion.div
      className={className}
      initial={reduceMotion ? false : { opacity: 0, y: 18 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.48, delay, ease: [0.22, 1, 0.36, 1] }}
    >
      {children}
    </motion.div>
  )
}

function Logo({ light = false, onClick }: { light?: boolean; onClick?: () => void }) {
  return (
    <button className={`brand-lockup ${light ? 'brand-lockup-light' : ''}`} onClick={onClick} aria-label="Go to SpeTracker home">
      <span className="brand-mark"><span /></span>
      <span className="brand-word">Spe<span>Tracker</span></span>
    </button>
  )
}

function Button({
  children,
  onClick,
  variant = 'primary',
  icon,
  className = '',
  type = 'button',
  disabled = false,
}: {
  children: React.ReactNode
  onClick?: () => void
  variant?: 'primary' | 'secondary' | 'ghost' | 'outline-light' | 'light'
  icon?: React.ReactNode
  className?: string
  type?: 'button' | 'submit'
  disabled?: boolean
}) {
  return (
    <button type={type} className={`button button-${variant} ${className}`} onClick={onClick} disabled={disabled}>
      <span>{children}</span>{icon}
    </button>
  )
}

function IconButton({ label, children, onClick, active = false, disabled = false }: { label: string; children: React.ReactNode; onClick?: () => void; active?: boolean; disabled?: boolean }) {
  return <button className={`icon-button ${active ? 'icon-button-active' : ''}`} aria-label={label} title={label} onClick={onClick} disabled={disabled}>{children}</button>
}

function Waveform({ active = true, compact = false }: { active?: boolean; compact?: boolean }) {
  return (
    <div className={`waveform ${compact ? 'waveform-compact' : ''} ${active ? 'waveform-active' : ''}`} aria-label={active ? 'Animated waveform' : 'Waveform paused'}>
      {Array.from({ length: compact ? 18 : 28 }, (_, index) => <span key={index} style={{ '--bar-delay': `${index * 0.045}s`, '--bar-height': `${20 + ((index * 17) % 64)}%` } as React.CSSProperties} />)}
    </div>
  )
}

function PageLabel({ children, tone = 'dark' }: { children: React.ReactNode; tone?: 'dark' | 'light' }) {
  return <div className={`page-label page-label-${tone}`}><span className="label-dot" />{children}</div>
}

function App() {
  const [view, setView] = useState(() => viewFromPath(window.location.pathname))
  const [speechProvider] = useState(() => new BrowserSpeechProvider())
  const [scripts, setScripts] = useState<Script[]>(() => loadScripts())
  const [settings, setSettings] = useState<Settings>(() => loadSettings())
  const [workspace, setWorkspace] = useState<Workspace>(() => {
    const loaded = loadWorkspace()
    if (selectedDraft(scripts, loaded)) return loaded
    return withDraft(loaded, { id: crypto.randomUUID(), title: 'Untitled presentation', text: '' })
  })
  const selected = selectedDraft(scripts, workspace)
  const currentTitle = selected?.title ?? 'Untitled presentation'
  const currentText = selected?.text ?? ''
  const [toast, setToast] = useState('')
  const [liveSummary, setLiveSummary] = useState<{ title: string; committed: number; total: number; elapsedSeconds: number } | null>(null)
  const prefersReducedMotion = useReducedMotion()
  const reduceMotion = Boolean(settings.reduceMotion || prefersReducedMotion)

  useEffect(() => {
    const handlePopState = () => setView(viewFromPath(window.location.pathname))
    window.addEventListener('popstate', handlePopState)
    return () => window.removeEventListener('popstate', handlePopState)
  }, [])

  useEffect(() => {
    if (!saveSettings(settings)) setToast('Could not save preferences on this device')
  }, [settings])

  useEffect(() => {
    if (view === 'studio' && !canPresent(selected)) {
      window.history.replaceState({}, '', routeMap.editor)
      setView('editor')
      setToast('Choose a script with text before presenting')
    }
  }, [view, selected])

  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(''), 2600)
    return () => window.clearTimeout(timer)
  }, [toast])

  const navigate = (next: View, options?: { replace?: boolean }) => {
    if (next === 'studio' && !canPresent(selected)) {
      setToast('Choose a script with text before presenting')
      return
    }
    navigateTo(next, options)
  }

  const openScript = (script: Script, destination: View = 'editor') => {
    const next = { ...workspace, selectedId: script.id }
    setWorkspace(next)
    if (!saveWorkspace(next)) setToast('Selection could not be saved on this device')
    if (destination === 'studio' && !canPresent(selectedDraft(scripts, next))) {
      setToast('Choose a script with text before presenting')
      return
    }
    navigateTo(destination)
  }

  const navigateTo = (next: View, options?: { replace?: boolean }) => {
    const path = routeMap[next]
    if (window.location.pathname !== path) window.history[options?.replace ? 'replaceState' : 'pushState']({}, '', path)
    setView(next)
    window.scrollTo({ top: 0, behavior: reduceMotion ? 'auto' : 'smooth' })
  }

  const updateDraft = (changes: Partial<ScriptDraft>) => {
    if (!selected) return
    const next = withDraft(workspace, { ...selected, ...changes })
    setWorkspace(next)
    if (!saveWorkspace(next)) setToast('Draft could not be saved on this device')
  }

  const saveCurrentScript = () => {
    if (!selected) return
    const nextScripts = upsertScript(scripts, selected, formatDuration(currentText, settings.pace))
    if (!saveScripts(nextScripts)) {
      setToast('Script could not be saved on this device')
      return
    }
    setScripts(nextScripts)
    const nextWorkspace = withoutDraft(workspace, selected.id)
    setWorkspace(nextWorkspace)
    if (!saveWorkspace(nextWorkspace)) setToast('Script saved, but selection could not be saved')
    else setToast('Script saved locally')
  }

  const createNew = () => {
    const next = withDraft(workspace, { id: crypto.randomUUID(), title: 'Untitled presentation', text: '' })
    setWorkspace(next)
    if (!saveWorkspace(next)) setToast('Draft could not be saved on this device')
    navigate('editor')
  }

  const loadSample = () => {
    const sample = sampleScripts[0]
    const next = withDraft(workspace, sampleDraft(sample, crypto.randomUUID()))
    setWorkspace(next)
    if (!saveWorkspace(next)) setToast('Sample loaded, but draft could not be saved')
    else setToast('Sample script loaded')
    navigateTo('editor')
  }

  return (
    <div className={`app-root ${settings.theme === 'light' ? 'app-light' : ''} ${settings.highContrast ? 'app-high-contrast' : ''}`}>
      <AnimatePresence mode="wait">
        {view === 'home' ? (
          <motion.div key="home" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
            <LandingPage navigate={navigate} onStart={loadSample} reduceMotion={reduceMotion} />
          </motion.div>
        ) : view === 'not-found' ? (
          <motion.main key="not-found" className="page-content about-hero" exit={{ opacity: 0 }}>
            <h1>404 · Page not found</h1>
            <p>Check the address or return to the SpeTracker home page.</p>
            <Button onClick={() => navigate('home')}>Go to home</Button>
          </motion.main>
        ) : (
          <motion.div key={view} initial={reduceMotion ? false : { opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={{ duration: 0.3 }} className="app-layout">
            <AppSidebar view={view} navigate={navigate} />
            <main className="app-main">
              <AppTopbar view={view} navigate={navigate} />
              {view === 'dashboard' && <DashboardPage scripts={scripts} onCreate={createNew} onEdit={openScript} onPresent={(script) => openScript(script, 'studio')} onSample={loadSample} reduceMotion={reduceMotion} />}
              {view === 'editor' && <EditorPage title={currentTitle} text={currentText} setTitle={(title) => updateDraft({ title })} setText={(text) => updateDraft({ text })} onSave={saveCurrentScript} onSample={loadSample} onStart={() => navigate('studio')} settings={settings} setSettings={setSettings} reduceMotion={reduceMotion} />}
              {view === 'studio' && canPresent(selected) && <StudioPage speechProvider={speechProvider} title={currentTitle} text={currentText} settings={settings} setSettings={setSettings} onExit={(summary) => { setLiveSummary(summary); navigate('summary') }} onBack={() => navigate('editor')} reduceMotion={reduceMotion} />}
              {view === 'summary' && <SummaryPage liveSummary={liveSummary} onPractice={() => navigate('studio')} onDashboard={() => navigate('dashboard')} reduceMotion={reduceMotion} />}
              {view === 'settings' && <SettingsPage settings={settings} setSettings={setSettings} reduceMotion={reduceMotion} />}
              {view === 'about' && <AboutPage onStart={() => navigate('editor')} reduceMotion={reduceMotion} />}
            </main>
          </motion.div>
        )}
      </AnimatePresence>
      <AnimatePresence>
        {toast && <motion.div className="toast" initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 16 }}><Check size={15} />{toast}</motion.div>}
      </AnimatePresence>
    </div>
  )
}

function MarketingNav({ navigate, onStart }: { navigate: (view: View) => void; onStart: () => void }) {
  return (
    <header className="marketing-nav">
      <Logo onClick={() => navigate('home')} />
      <nav className="marketing-links">
        <button onClick={() => document.getElementById('how-it-works')?.scrollIntoView({ behavior: 'smooth' })}>Product</button>
        <button onClick={() => document.getElementById('how-it-works')?.scrollIntoView({ behavior: 'smooth' })}>How it works</button>
        <button onClick={() => document.getElementById('features')?.scrollIntoView({ behavior: 'smooth' })}>Features</button>
      </nav>
      <div className="marketing-actions"><button className="nav-signin" onClick={() => navigate('dashboard')}>Sign in</button><Button onClick={onStart} variant="primary" icon={<ArrowUpRight size={15} />}>Get started</Button></div>
      <button className="mobile-menu-button" aria-label="Open navigation"><Menu size={21} /></button>
    </header>
  )
}

function HeroInstrument({ reduceMotion }: { reduceMotion: boolean }) {
  const [active, setActive] = useState(12)
  const heroWords = 'Good morning everyone, and thank you for being here. Today I want to talk about the small decisions that shape a big idea.'.split(' ')
  useEffect(() => {
    if (reduceMotion) return
    const timer = window.setInterval(() => setActive((current) => current >= heroWords.length - 1 ? 0 : current + 1), 640)
    return () => window.clearInterval(timer)
  }, [heroWords.length, reduceMotion])
  return (
    <div className="hero-instrument">
      <div className="instrument-topline"><span><span className="live-dot" /> Listening · demo</span><span>01:18 / 03:12</span></div>
      <div className="instrument-copy">
        <div className="instrument-kicker">Opening keynote <span>·</span> 01</div>
        <p>{heroWords.map((word, index) => <motion.span key={`${word}-${index}`} className={`hero-word ${index < active ? 'hero-word-spoken' : ''} ${index === active ? 'hero-word-current' : ''}`} animate={reduceMotion ? undefined : { opacity: index <= active ? 1 : 0.34 }} transition={{ duration: 0.28 }}>{word} </motion.span>)}</p>
      </div>
      <div className="instrument-bottom"><div className="instrument-wave"><Waveform active={!reduceMotion} compact /></div><div className="instrument-progress"><span style={{ width: `${Math.max(8, ((active + 1) / heroWords.length) * 100)}%` }} /></div><span className="instrument-percent">42%</span></div>
      <div className="instrument-callout"><Mic2 size={15} /><span>Demo mode · speech tracking is simulated</span><ArrowUpRight size={14} /></div>
    </div>
  )
}

function LandingPage({ navigate, onStart, reduceMotion }: { navigate: (view: View) => void; onStart: () => void; reduceMotion: boolean }) {
  return (
    <div className="marketing-page">
      <MarketingNav navigate={navigate} onStart={onStart} />
      <section className="landing-hero">
        <div className="hero-copy">
          <Reveal reduceMotion={reduceMotion}><PageLabel>Voice-following teleprompter</PageLabel></Reveal>
          <Reveal reduceMotion={reduceMotion} delay={0.08}><h1>Never lose your place.<br /><em>Even when you lose your words.</em></h1></Reveal>
          <Reveal reduceMotion={reduceMotion} delay={0.15}><p className="hero-description">Your presentation script, following every word you speak. Practice with confidence and present without memorizing.</p></Reveal>
          <Reveal reduceMotion={reduceMotion} delay={0.22}><div className="hero-actions"><Button onClick={onStart} icon={<ArrowUpRight size={16} />}>Start presenting</Button><button className="text-link" onClick={() => document.getElementById('experience')?.scrollIntoView({ behavior: 'smooth' })}>Explore the experience <ArrowRight size={15} /></button></div></Reveal>
          <Reveal reduceMotion={reduceMotion} delay={0.3}><div className="hero-proof"><span className="proof-line" /><span>For the moments when the room is waiting for you.</span></div></Reveal>
        </div>
        <Reveal reduceMotion={reduceMotion} delay={0.12} className="hero-visual"><HeroInstrument reduceMotion={reduceMotion} /></Reveal>
        <div className="hero-index">01 <span>/</span> 06</div>
      </section>

      <section className="manifesto-section" id="experience">
        <div className="section-intro"><PageLabel>Why SpeTracker</PageLabel><h2>When your words<br /><em>keep up with you.</em></h2></div>
        <div className="manifesto-body"><p className="large-statement">The script should be a safety net, not a tightrope.</p><p>SpeTracker is built for the pause, the pivot, and the sentence you say a little differently than you practiced. It follows your rhythm so you can focus on the people in front of you.</p><button className="text-link" onClick={() => document.getElementById('how-it-works')?.scrollIntoView({ behavior: 'smooth' })}>See how it works <ArrowDownSmall /></button></div>
      </section>

      <section className="how-section" id="how-it-works">
        <div className="section-headline"><PageLabel>Three quiet shifts</PageLabel><h2>A better way to<br /><em>hold your place.</em></h2><p>Less pressure on memory. More room for presence.</p></div>
        <div className="steps-list">
          <Step number="01" title="Bring your words" copy="Paste a script, a few notes, or the outline you are still shaping. SpeTracker keeps the writing surface calm and readable." icon={<PenLine size={19} />} />
          <Step number="02" title="Find your pace" copy="Practice with adjustable type, generous spacing, and a reading speed that responds to the way you actually speak." icon={<Gauge size={19} />} />
          <Step number="03" title="Stay with the room" copy="In demo mode, watch the reading position move through your words. A future voice engine will follow your real delivery." icon={<Radio size={19} />} />
        </div>
      </section>

      <section className="tracking-section" id="features">
        <div className="tracking-copy"><PageLabel tone="light">The tracking concept</PageLabel><h2>Follow the speaker.<br /><em>Not the other way around.</em></h2><p>The most useful teleprompter is not the one that asks you to perform perfectly. It is the one that understands where you are, even when the sentence changes.</p><div className="tracking-notes"><span><span className="state-dot state-spoken" />Spoken</span><span><span className="state-dot state-current" />Current</span><span><span className="state-dot state-upcoming" />Upcoming</span><span><span className="state-dot state-skipped" />Unconfirmed</span></div></div>
        <div className="tracking-card"><div className="tracking-card-top"><span>LIVE MATCHING CONCEPT</span><span>LOCAL DEMO</span></div><div className="tracking-script"><p><span className="spoken-copy">A good presentation is one of those choices.</span> <span className="current-copy">It is</span> <span className="muted-copy">a promise to make an idea easier to carry from one mind to another.</span></p></div><div className="tracking-footer"><Waveform active compact /><span>Reading position · 58%</span></div></div>
      </section>

      <section className="use-cases-section"><div className="use-cases-header"><PageLabel>Made for real rooms</PageLabel><h2>For every voice<br /><em>finding its way.</em></h2></div><div className="use-cases-grid"><UseCase number="01" title="The student" copy="Keep the structure close while you find the confidence to make a presentation your own." /><UseCase number="02" title="The second-language speaker" copy="Give yourself more room to pause, pronounce, and stay connected to the meaning." /><UseCase number="03" title="The thoughtful teacher" copy="Shape the pace of a lecture without losing the thread of the story you want students to remember." /><UseCase number="04" title="The creator" copy="Stay natural on camera with a quiet prompt that supports the take, not the performance." /></div></section>

      <section className="privacy-section"><div className="privacy-mark"><LockKeyhole size={24} /></div><div><PageLabel>Privacy, by default</PageLabel><h2>Your words stay<br /><em>close to you.</em></h2><p>Scripts and settings stay in this browser. Demo mode uses prepared text without a microphone. Starting live speech requires microphone permission; recognition may be processed by a remote browser service.</p></div><div className="privacy-aside"><ShieldCheck size={18} /><span>Scripts stored locally<br />Browser speech service may be remote</span></div></section>

      <section className="final-cta"><div className="final-cta-index">SPE / 06</div><h2>Practice the moment,<br /><em>not the panic.</em></h2><p>Make your next presentation feel more like you.</p><Button onClick={onStart} variant="light" icon={<ArrowUpRight size={16} />}>Start presenting</Button></section>
      <footer className="marketing-footer"><Logo onClick={() => navigate('home')} /><div className="footer-note">Your words. Your pace.<br />Your presentation.</div><div className="footer-links"><button onClick={() => navigate('about')}>About</button><button onClick={() => navigate('dashboard')}>App preview</button><button onClick={() => navigate('settings')}>Settings</button></div><span className="footer-meta">© 2025 SpeTracker · Prototype</span></footer>
    </div>
  )
}

function ArrowDownSmall() { return <span className="arrow-down-small">↘</span> }

function Step({ number, title, copy, icon }: { number: string; title: string; copy: string; icon: React.ReactNode }) {
  return <article className="step-item"><div className="step-number">{number}</div><div className="step-icon">{icon}</div><div className="step-copy"><h3>{title}</h3><p>{copy}</p></div><ArrowRight size={17} className="step-arrow" /></article>
}

function UseCase({ number, title, copy }: { number: string; title: string; copy: string }) {
  return <article className="use-case"><span>{number}</span><h3>{title}</h3><p>{copy}</p><ArrowUpRight size={16} /></article>
}

function AppSidebar({ view, navigate }: { view: View; navigate: (view: View) => void }) {
  const mainLinks: { view: View; label: string; icon: React.ReactNode }[] = [
    { view: 'dashboard', label: 'Overview', icon: <LayoutDashboard size={17} /> },
    { view: 'editor', label: 'Script editor', icon: <FileText size={17} /> },
    { view: 'studio', label: 'Presentation studio', icon: <Presentation size={17} /> },
    { view: 'summary', label: 'Session summary', icon: <History size={17} /> },
  ]
  return <aside className="app-sidebar"><div className="sidebar-brand"><Logo light onClick={() => navigate('home')} /></div><div className="sidebar-section"><span className="sidebar-caption">Workspace</span>{mainLinks.map((link) => <button key={link.view} className={`sidebar-link ${view === link.view ? 'sidebar-link-active' : ''}`} onClick={() => navigate(link.view)}>{link.icon}<span>{link.label}</span>{link.view === 'studio' && <span className="sidebar-live">studio</span>}</button>)}</div><div className="sidebar-section sidebar-section-lower"><span className="sidebar-caption">Configure</span><button className={`sidebar-link ${view === 'settings' ? 'sidebar-link-active' : ''}`} onClick={() => navigate('settings')}><Settings2 size={17} /><span>Settings</span></button><button className={`sidebar-link ${view === 'about' ? 'sidebar-link-active' : ''}`} onClick={() => navigate('about')}><CircleHelp size={17} /><span>About SpeTracker</span></button></div><div className="sidebar-bottom"><div className="sidebar-status"><span className="live-dot" /><span>Demo or browser speech</span><span className="status-lock"><LockKeyhole size={12} /></span></div><div className="sidebar-user"><span className="avatar">A</span><div><strong>Guest presenter</strong><span>Prototype workspace</span></div><MoreHorizontal size={17} /></div></div></aside>
}

function AppTopbar({ view, navigate }: { view: View; navigate: (view: View) => void }) {
  const titles: Record<View, { eyebrow: string; title: string }> = { dashboard: { eyebrow: 'Workspace', title: 'Overview' }, editor: { eyebrow: 'Workspace / Draft', title: 'Script editor' }, studio: { eyebrow: 'Live room / Demo', title: 'Presentation studio' }, summary: { eyebrow: 'Review', title: 'Session summary' }, settings: { eyebrow: 'Workspace', title: 'Settings' }, about: { eyebrow: 'Product', title: 'About SpeTracker' }, home: { eyebrow: '', title: '' } }
  const current = titles[view]
  return <header className="app-topbar"><div className="topbar-title"><span>{current.eyebrow}</span><h1>{current.title}</h1></div><div className="topbar-actions"><div className="topbar-shortcut"><Command size={13} /> K <span>Search</span></div><IconButton label="Help"><CircleHelp size={18} /></IconButton><button className="topbar-avatar" onClick={() => navigate('settings')}>A</button></div></header>
}

function DashboardPage({ scripts, onCreate, onEdit, onPresent, onSample, reduceMotion }: { scripts: Script[]; onCreate: () => void; onEdit: (script: Script) => void; onPresent: (script: Script) => void; onSample: () => void; reduceMotion: boolean }) {
  const [query, setQuery] = useState('')
  const filtered = scripts.filter((script) => script.title.toLowerCase().includes(query.toLowerCase()))
  return <div className="page-content dashboard-page"><Reveal reduceMotion={reduceMotion}><div className="dashboard-welcome"><div><PageLabel>Friday, December 4, 2025</PageLabel><h2>Good morning, <em>apurb.</em></h2><p>Pick up where you left off, or make a little room for the next idea.</p></div><Button onClick={onCreate} icon={<Plus size={17} />}>New presentation</Button></div></Reveal><div className="dashboard-grid"><Reveal reduceMotion={reduceMotion} delay={0.08} className="quick-start-card"><div className="card-kicker"><Sparkles size={14} /> Quick start</div><h3>Make the room<br /><em>feel a little quieter.</em></h3><p>Start with the sample keynote to see how reading position, pace, and practice work together.</p><button className="card-link" onClick={onSample}>Open sample script <ArrowUpRight size={15} /></button><div className="quick-start-decoration"><span>01</span><span>WORDS<br />ON YOUR<br />SIDE</span></div></Reveal><Reveal reduceMotion={reduceMotion} delay={0.14} className="dashboard-stat-card"><div className="card-kicker">This week</div><strong>3</strong><span>practice sessions</span><div className="mini-bars">{[42, 65, 49, 76, 55, 82, 68].map((height, index) => <span key={index} style={{ height: `${height}%` }} className={index === 6 ? 'mini-bar-active' : ''} />)}</div><div className="stat-foot"><span>+2 from last week</span><ArrowUpRight size={14} /></div></Reveal></div><Reveal reduceMotion={reduceMotion} delay={0.2}><div className="section-toolbar"><div><span className="section-kicker">Your scripts</span><span className="section-count">{scripts.length} total</span></div><div className="script-tools"><label className="search-field"><Search size={16} /><input placeholder="Search scripts" value={query} onChange={(event) => setQuery(event.target.value)} /></label><IconButton label="Filter scripts"><SlidersHorizontal size={17} /></IconButton></div></div><div className="scripts-table">{filtered.map((script, index) => <ScriptRow key={script.id} script={script} index={index} onEdit={() => onEdit(script)} onPresent={() => onPresent(script)} />)}{filtered.length === 0 && <div className="empty-state"><FileText size={22} /><h3>No scripts found</h3><p>Try another search or create a new presentation.</p><Button onClick={onCreate} variant="secondary" icon={<Plus size={15} />}>Create script</Button></div>}</div></Reveal></div>
}

function ScriptRow({ script, index, onEdit, onPresent }: { script: Script; index: number; onEdit: () => void; onPresent: () => void }) {
  return <div className="script-row"><div className={`script-number accent-${script.accent}`}>{String(index + 1).padStart(2, '0')}</div><div className="script-name"><button onClick={onEdit}>{script.title}</button><span>{script.updatedAt}</span></div><div className="script-status"><span className={`status-pill status-${script.status.toLowerCase()}`}>{script.status}</span></div><div className="script-duration"><Clock3 size={14} />{script.duration}</div><button className="row-action" onClick={onPresent}><Play size={14} fill="currentColor" />Practice</button><button className="row-more" onClick={onEdit} aria-label={`Edit ${script.title}`}><ArrowUpRight size={16} /></button></div>
}

function EditorPage({ title, text, setTitle, setText, onSave, onSample, onStart, settings, setSettings, reduceMotion }: { title: string; text: string; setTitle: (value: string) => void; setText: (value: string) => void; onSave: () => void; onSample: () => void; onStart: () => void; settings: Settings; setSettings: (settings: Settings) => void; reduceMotion: boolean }) {
  const words = formatWordCount(text)
  const paragraphs = text.trim() ? text.trim().split(/\n\s*\n/).length : 0
  return <div className="page-content editor-page"><Reveal reduceMotion={reduceMotion}><div className="editor-heading"><div><PageLabel>Writing surface</PageLabel><input className="editor-title-input" value={title} onChange={(event) => setTitle(event.target.value)} aria-label="Script title" /><p>Shape the words before you shape the room.</p></div><div className="editor-heading-actions"><button className="subtle-action" onClick={onSample}><Upload size={15} />Load sample</button><Button onClick={onSave} variant="secondary" icon={<Save size={15} />}>Save script</Button><Button onClick={onStart} icon={<Play size={15} fill="currentColor" />}>Start presenting</Button></div></div></Reveal><div className="editor-layout"><Reveal reduceMotion={reduceMotion} delay={0.08} className="writing-panel"><div className="writing-toolbar"><span><PenLine size={15} />Draft</span><div><button aria-label="Bold"><strong>B</strong></button><button aria-label="Align left"><AlignLeft size={15} /></button><button aria-label="Copy script" onClick={() => navigator.clipboard?.writeText(text)}><Copy size={15} /></button></div></div><textarea className="script-textarea" value={text} onChange={(event) => setText(event.target.value)} placeholder="Paste your presentation script here…" spellCheck="true" /><div className="writing-footer"><span>Local draft</span><span>{text.length} characters</span></div></Reveal><Reveal reduceMotion={reduceMotion} delay={0.14} className="editor-aside"><div className="aside-card preview-card"><div className="aside-card-header"><span>Reading preview</span><Eye size={15} /></div><div className="preview-copy">{text ? text.split(/\n\s*\n/).slice(0, 2).map((paragraph, index) => <p key={index}>{paragraph}</p>) : <span className="preview-empty">Your script preview will appear here.</span>}</div><div className="preview-footer"><span className="preview-cursor" />Next word follows your voice</div></div><div className="aside-card"><div className="aside-card-header"><span>Script stats</span><TimerReset size={15} /></div><div className="stats-grid"><Stat label="Words" value={String(words)} /><Stat label="Paragraphs" value={String(paragraphs)} /><Stat label="Read time" value={formatDuration(text, settings.pace)} /><Stat label="Characters" value={String(text.length)} /></div></div><div className="aside-card controls-card"><div className="aside-card-header"><span>Reading settings</span><SlidersHorizontal size={15} /></div><label className="range-label"><span><Type size={14} />Font size</span><strong>{settings.fontSize}px</strong></label><input type="range" min="24" max="48" value={settings.fontSize} onChange={(event) => setSettings({ ...settings, fontSize: Number(event.target.value) })} /><label className="range-label"><span><Gauge size={14} />Reading pace</span><strong>{settings.pace.toFixed(1)}×</strong></label><input type="range" min="0.7" max="1.5" step="0.1" value={settings.pace} onChange={(event) => setSettings({ ...settings, pace: Number(event.target.value) })} /></div></Reveal></div></div>
}

function Stat({ label, value }: { label: string; value: string }) { return <div className="stat"><strong>{value}</strong><span>{label}</span></div> }

function StudioPage({ speechProvider, title, text, settings, setSettings, onExit, onBack, reduceMotion }: { speechProvider: BrowserSpeechProvider; title: string; text: string; settings: Settings; setSettings: (settings: Settings) => void; onExit: (summary: { title: string; committed: number; total: number; elapsedSeconds: number } | null) => void; onBack: () => void; reduceMotion: boolean }) {
  const session = usePresentationSession(text, { provider: speechProvider, language: settings.speechLanguage })
  const { alignment } = session
  const wordCount = session.document.tokens.length
  const [demo, setDemo] = useState(false)
  const [secondsDemo, setSecondsDemo] = useState(0)
  const [ending, setEnding] = useState(false)
  const [demoPaused, setDemoPaused] = useState(false)
  const currentWordRef = useRef<HTMLSpanElement | null>(null)
  useEffect(() => { if (!demo || demoPaused) return; const timer = window.setInterval(() => setSecondsDemo((value) => value + 1), 1000); return () => window.clearInterval(timer) }, [demo, demoPaused])
  const toggleFullscreen = async () => { try { if (!document.fullscreenElement) await document.documentElement.requestFullscreen(); else await document.exitFullscreen() } catch { /* embedded previews may not support fullscreen */ } }
  const sessionLabels = {
    idle: 'Ready', starting: 'Starting', listening: 'Listening', reconnecting: 'Reconnecting',
    paused: 'Paused', stopping: 'Stopping', stopped: 'Stopped', error: 'Recognition error', unsupported: 'Unsupported browser',
  }
  const statusLabel = demo ? (demoPaused ? 'Demo paused' : 'Demo running') : sessionLabels[session.status]
  const showProviderDetail = demo || ['paused', 'reconnecting', 'error', 'stopped'].includes(session.status)
  const providerDetail = session.providerStatus === 'termination-unconfirmed' ? 'Recognition shutdown unconfirmed'
    : showProviderDetail && session.providerStatus === 'stopping' ? 'Stopping recognition'
    : session.status === 'reconnecting' && session.providerStatus === 'starting' ? 'Starting recognition' : null
  const canPauseLive = session.status === 'listening' || session.status === 'reconnecting'
  const listenCopy = demo ? 'The demo advances at your reading pace.'
    : session.providerStatus === 'termination-unconfirmed' ? 'The browser has yet to confirm that recognition ended.'
    : session.status === 'reconnecting' ? 'Speech tracking will retry automatically. Your progress is saved for this session.'
    : session.providerStatus === 'stopping' ? 'Waiting for the browser to finish stopping recognition.'
    : session.status === 'unsupported' ? 'Speech recognition is unavailable in this browser.'
    : session.status === 'listening' ? 'Browser speech recognition is listening.'
    : session.status === 'paused' ? 'Resume to continue speech tracking.'
    : 'Start listening to follow your speech.'
  const startDemo = () => { session.stop(); setDemo(true); setDemoPaused(false); setSecondsDemo(0) }
  const demoCursor = demoCursorAt(secondsDemo, settings.pace, wordCount)
  const displayIndex = demo ? Math.min(wordCount - 1, demoCursor) : alignment.currentTokenIndex ?? 0
  const progress = readingProgress(wordCount, demo ? demoCursor : alignment.committedCursor)
  const pieces = useMemo(() => readingPieces(session.document, demo ? 'demo' : 'live', alignment, demoCursor), [session.document, demo, alignment, demoCursor])
  const renderedPieces = useMemo(
    () => pieces.map((piece) => piece.state
      ? <span key={piece.key} ref={piece.tokenIndex === displayIndex ? currentWordRef : undefined} className={`reading-word reading-word-${piece.state}`}>{piece.text}</span>
      : <span key={piece.key}>{piece.text}</span>),
    [pieces, displayIndex],
  )
  const startLive = () => { setDemo(false); setDemoPaused(false); void session.start() }
  const endSession = async () => {
    if (ending) return
    setEnding(true)
    if (demo) { onExit(null); return }
    const finished = await session.finish()
    onExit({ title, committed: finished.alignment.committedCursor, total: wordCount, elapsedSeconds: finished.elapsedSeconds })
  }
  useEffect(() => {
    if (!settings.autoScroll || displayIndex < 0 || (!demo && session.status !== 'listening')) return
    const word = currentWordRef.current
    if (!word) return
    const bounds = word.getBoundingClientRect()
    if (bounds.top < window.innerHeight * 0.2 || bounds.bottom > window.innerHeight * 0.75) word.scrollIntoView({ block: 'center', behavior: 'auto' })
  }, [displayIndex, settings.autoScroll, demo, session.status])
  return <div className="studio-page"><div className="studio-topbar"><div className="studio-brand"><Logo light onClick={onBack} /><span className="studio-divider" /><span className="studio-breadcrumb">{session.supported ? `${title} — live speech tracking` : `${title} — browser compatibility`}</span></div><div className="studio-demo-badge" role="status"><span className={`live-dot ${session.status === 'listening' ? '' : 'studio-status-muted'}`} />{statusLabel}{providerDetail && <span> · {providerDetail}</span>}</div><div className="studio-top-actions"><IconButton label="Help"><CircleHelp size={17} /></IconButton><IconButton label="Exit presentation" onClick={endSession} disabled={ending}><X size={18} /></IconButton></div></div><div className="studio-content"><div className="studio-reading-header"><div><span className="studio-eyebrow">Reading position</span><span className="studio-position">{progress}<small>%</small></span></div><div className="studio-sentence-count">{demo ? 'Timed demo' : alignment.diagnostics.message}<span>/</span>{wordCount} words</div><div className="studio-timer"><Clock3 size={15} />{formatTimer(demo ? secondsDemo : session.elapsedSeconds)}</div></div><div className="studio-progress-line"><span style={{ width: `${progress}%` }} /></div><div className="studio-reading-grid"><div className="reading-column"><div className="reading-context">{title} <span>·</span> {demo ? 'timed demo' : session.status === 'unsupported' ? 'unsupported' : 'voice following'}</div><div className="reading-copy" style={{ fontSize: `${settings.fontSize}px` }}>{renderedPieces}</div><div className="reading-note"><span className="note-rule" />{demo ? 'Timed demo playback uses prepared text.' : 'Live speech requires microphone permission. Your browser may send audio to a remote recognition service.'}</div></div><aside className="studio-right-rail"><div className="listen-card"><div className="listen-header"><span className="studio-eyebrow">Listening status</span><span className={`listen-state ${session.status === 'listening' ? 'is-listening' : ''}`}><span />{statusLabel}</span></div><div className="mic-orb"><div className="mic-ring mic-ring-outer" /><div className="mic-ring mic-ring-inner" /><div className="mic-core"><Mic2 size={24} /></div></div><Waveform active={session.status === 'listening' && !reduceMotion} /><div className="listen-copy">{listenCopy}{!demo && session.error && <p role="status">{session.error.message}</p>}</div>{settings.showTranscript && !demo && <div className="transcript-preview"><div><span>Live transcript</span><span className="transcript-label">{alignment.lastMatch ? alignment.lastMatch.transcript.map((item) => item.text).join(' ') : 'waiting'}</span></div><p>{alignment.diagnostics.message}</p></div>}</div><div className="scenario-card"><label>Session evidence</label><p>{demo ? demoCursor : alignment.committedCursor} of {wordCount} words {demo ? 'advanced in demo' : 'committed'} · {demo ? 0 : alignment.diagnostics.extraSpeechCount} extra words in last result · {demo ? 0 : alignment.confirmedSkips.length} skipped</p><p>{!demo && `Last alignment confidence: ${Math.round(alignment.alignmentConfidence * 100)}%`}</p>{!demo && alignment.diagnostics.recoveredSequenceGap && <p>Recovered a transcript sequence gap. Missing speech may affect alignment.</p>}</div></aside></div></div><div className="studio-controls"><div className="control-group"><button className="control-button control-button-primary" onClick={demo ? () => setDemoPaused((value) => !value) : canPauseLive ? session.pause : session.status === 'paused' ? session.resume : startLive} disabled={ending || (!demo && (!session.supported || session.status === 'starting' || session.status === 'stopping'))}>{!demo && canPauseLive ? <Pause size={16} fill="currentColor" /> : <Play size={16} fill="currentColor" />}{demo ? demoPaused ? 'Resume demo' : 'Pause demo' : canPauseLive ? 'Pause' : session.status === 'paused' ? 'Resume' : 'Start listening'}</button><button className="control-button" onClick={session.resume} disabled={ending || demo || session.status !== 'paused'}><Play size={15} />Resume</button><button className="control-button" onClick={() => { if (demo) { setDemo(false); setSecondsDemo(0); setDemoPaused(false) } else session.stop() }} disabled={ending}><RotateCcw size={15} />Stop</button></div><div className="control-group control-group-center"><button className="control-button" onClick={startDemo} disabled={ending}><Radio size={15} />Demo fallback</button></div><div className="control-group control-group-end"><label className="studio-font-control"><Type size={14} /><input type="range" min="24" max="48" value={settings.fontSize} onChange={(event) => setSettings({ ...settings, fontSize: Number(event.target.value) })} /><span>{settings.fontSize}</span></label><IconButton label="Fullscreen" onClick={toggleFullscreen}><Maximize2 size={17} /></IconButton><button className="exit-button" onClick={endSession} disabled={ending}>{ending ? 'Finishing session…' : 'End session'} <ArrowRight size={15} /></button></div></div></div>
}

function SummaryPage({ liveSummary, onPractice, onDashboard, reduceMotion }: { liveSummary: { title: string; committed: number; total: number; elapsedSeconds: number } | null; onPractice: () => void; onDashboard: () => void; reduceMotion: boolean }) {
  if (liveSummary) return <div className="page-content summary-page"><Reveal reduceMotion={reduceMotion}><div className="summary-heading"><div><PageLabel>Live session · observed alignment</PageLabel><h2>Practice review</h2><p>{liveSummary.title}</p></div><div className="summary-actions"><Button variant="secondary" onClick={onDashboard} icon={<ArrowLeft size={15} />}>Back to overview</Button><Button onClick={onPractice} icon={<RotateCcw size={15} />}>Practice again</Button></div></div></Reveal><div className="summary-overview"><div className="summary-hero-stat"><span>Committed script position</span><strong>{readingProgress(liveSummary.total, liveSummary.committed)}<small>%</small></strong></div><div className="summary-stats"><Stat label="Active duration" value={formatTimer(liveSummary.elapsedSeconds)} /><Stat label="Script tokens reached" value={String(liveSummary.committed)} /><Stat label="Total script tokens" value={String(liveSummary.total)} /></div></div><div className="demo-disclaimer"><Radio size={15} /><span>These figures describe alignment position and active listening duration; they do not measure words actually spoken or presentation quality.</span></div></div>

  return <div className="page-content summary-page"><Reveal reduceMotion={reduceMotion}><div className="summary-heading"><div><PageLabel>Demo session · sample data</PageLabel><h2>A little more<br /><em>room to breathe.</em></h2><p>Opening keynote — The quiet decisions · completed just now</p></div><div className="summary-actions"><Button variant="secondary" onClick={onDashboard} icon={<ArrowLeft size={15} />}>Back to overview</Button><Button onClick={onPractice} icon={<RotateCcw size={15} />}>Practice again</Button></div></div></Reveal><div className="summary-overview"><div className="summary-hero-stat"><span>Session coverage</span><strong>78<small>%</small></strong><div className="summary-ring"><span>GOOD<br />MOMENTUM</span></div></div><div className="summary-stats"><Stat label="Duration" value="03:12" /><Stat label="Words spoken" value="142" /><Stat label="Unspoken" value="31" /><Stat label="Sections skipped" value="02" /></div></div><div className="summary-lower"><Reveal reduceMotion={reduceMotion} delay={0.12} className="timeline-card"><div className="summary-card-head"><div><span className="section-kicker">Speaking timeline</span><h3>Where the room moved with you</h3></div><span className="chart-legend"><i />Words matched</span></div><div className="timeline-chart"><div className="chart-axis"><span>100%</span><span>75%</span><span>50%</span><span>25%</span><span>0%</span></div><div className="chart-bars">{[38, 54, 67, 58, 78, 83, 72, 88, 76, 92, 81, 86, 74, 94, 78, 85, 69, 77, 88, 91].map((height, index) => <span key={index} style={{ height: `${height}%` }} />)}</div><div className="chart-labels"><span>0:00</span><span>0:45</span><span>1:30</span><span>2:15</span><span>3:12</span></div></div></Reveal><Reveal reduceMotion={reduceMotion} delay={0.18} className="suggestions-card"><div className="summary-card-head"><div><span className="section-kicker">Next practice</span><h3>Three gentle nudges</h3></div><Sparkles size={17} /></div><Suggestion number="01" text="Try the opening sentence at a 0.9× pace. Your ideas land clearly when you leave yourself one extra beat." /><Suggestion number="02" text="The transition into the second section was skipped. Mark a breath there as a friendly anchor." /><Suggestion number="03" text="You stayed with the room for the final minute. Keep that same ease in the next run." /></Reveal></div><div className="demo-disclaimer"><Radio size={15} /><span>This is sample demo data, not a review of your live speech session.</span></div></div>
}

function Suggestion({ number, text }: { number: string; text: string }) { return <div className="suggestion"><span>{number}</span><p>{text}</p><ArrowUpRight size={15} /></div> }

function SettingsPage({ settings, setSettings, reduceMotion }: { settings: Settings; setSettings: (settings: Settings) => void; reduceMotion: boolean }) {
  const update = <K extends keyof Settings>(key: K, value: Settings[K]) => setSettings({ ...settings, [key]: value })
  return <div className="page-content settings-page"><Reveal reduceMotion={reduceMotion}><div className="settings-heading"><PageLabel>Personal workspace</PageLabel><h2>Set the room<br /><em>to your rhythm.</em></h2><p>Small choices make the reading experience feel like yours. Everything saves locally in this prototype.</p></div></Reveal><div className="settings-layout"><Reveal reduceMotion={reduceMotion} delay={0.08} className="settings-nav"><span className="settings-nav-label">Preferences</span><button className="settings-nav-active"><Sun size={16} />Appearance</button><button><Type size={16} />Typography</button><button><Presentation size={16} />Presentation</button><button><Accessibility size={16} />Accessibility</button></Reveal><Reveal reduceMotion={reduceMotion} delay={0.14} className="settings-panels"><SettingPanel icon={<Sun size={17} />} title="Appearance" copy="Choose the surface you want to practice on."><div className="theme-toggle"><button className={`theme-option ${settings.theme === 'dark' ? 'theme-option-active' : ''}`} onClick={() => update('theme', 'dark')}><Moon size={16} /><span>Dark studio</span><small>Near-black / lime</small></button><button className={`theme-option ${settings.theme === 'light' ? 'theme-option-active' : ''}`} onClick={() => update('theme', 'light')}><Sun size={16} /><span>Light paper</span><small>Warm white / ink</small></button></div></SettingPanel><SettingPanel icon={<Type size={17} />} title="Typography" copy="Keep the script large enough to disappear into the background."><PreferenceRow label="Base font size" note="Used in the presentation studio"><span className="inline-control"><button onClick={() => update('fontSize', Math.max(24, settings.fontSize - 2))}>−</button><strong>{settings.fontSize}px</strong><button onClick={() => update('fontSize', Math.min(48, settings.fontSize + 2))}>+</button></span></PreferenceRow><PreferenceRow label="Reading pace" note="Adjust how quickly demo words move"><span className="inline-control"><button onClick={() => update('pace', Math.max(0.7, Number((settings.pace - 0.1).toFixed(1))))}>−</button><strong>{settings.pace.toFixed(1)}×</strong><button onClick={() => update('pace', Math.min(1.5, Number((settings.pace + 0.1).toFixed(1))))}>+</button></span></PreferenceRow></SettingPanel><SettingPanel icon={<Presentation size={17} />} title="Presentation preferences" copy="Make the studio work the way you rehearse."><PreferenceRow label="Auto-scroll demo" note="Move through words at your selected pace"><Toggle checked={settings.autoScroll} onChange={(checked) => update('autoScroll', checked)} /></PreferenceRow><PreferenceRow label="Speech language" note="English recognition target (Bengali planned for a future provider)"><select className="language-select" aria-label="Speech recognition language" value={settings.speechLanguage} onChange={(event) => update('speechLanguage', event.target.value)}>{speechLanguageOptions.map((option) => <option key={option.code} value={option.code}>{option.label}</option>)}</select></PreferenceRow><PreferenceRow label="Show live transcript" note="Show recognized text during live speech"><Toggle checked={settings.showTranscript} onChange={(checked) => update('showTranscript', checked)} /></PreferenceRow><PreferenceRow label="Keep screen awake" note="Preference saved for a future native runtime"><Toggle checked={settings.keepScreenAwake} onChange={(checked) => update('keepScreenAwake', checked)} /></PreferenceRow></SettingPanel><SettingPanel icon={<Accessibility size={17} />} title="Accessibility" copy="Keep motion and contrast comfortable for you."><PreferenceRow label="Reduce motion" note="Prefer fades over movement"><Toggle checked={settings.reduceMotion} onChange={(checked) => update('reduceMotion', checked)} /></PreferenceRow><PreferenceRow label="High contrast" note="Increase state and text contrast"><Toggle checked={settings.highContrast} onChange={(checked) => update('highContrast', checked)} /></PreferenceRow></SettingPanel><div className="settings-reset"><button onClick={() => setSettings(defaultSettings)}><RotateCcw size={14} />Reset preferences</button><span>Stored only on this device</span></div></Reveal></div></div>
}

function SettingPanel({ icon, title, copy, children }: { icon: React.ReactNode; title: string; copy: string; children: React.ReactNode }) { return <section className="setting-panel"><div className="setting-panel-heading"><div className="setting-icon">{icon}</div><div><h3>{title}</h3><p>{copy}</p></div></div><div className="setting-panel-body">{children}</div></section> }
function PreferenceRow({ label, note, children }: { label: string; note: string; children: React.ReactNode }) { return <div className="preference-row"><div><strong>{label}</strong><span>{note}</span></div>{children}</div> }
function Toggle({ checked, onChange }: { checked: boolean; onChange: (checked: boolean) => void }) { return <button className={`toggle ${checked ? 'toggle-on' : ''}`} onClick={() => onChange(!checked)} aria-pressed={checked}><span /></button> }

function AboutPage({ onStart, reduceMotion }: { onStart: () => void; reduceMotion: boolean }) {
  return <div className="page-content about-page"><Reveal reduceMotion={reduceMotion}><div className="about-hero"><PageLabel>About the prototype</PageLabel><h2>Good tools do not<br /><em>take the stage.</em></h2><p>SpeTracker is an early frontend exploration of a voice-following teleprompter for people who want a little more confidence without sounding less like themselves.</p><Button onClick={onStart} icon={<ArrowUpRight size={16} />}>Try the demo</Button></div></Reveal><div className="about-grid"><div className="about-card about-card-dark"><span>01 / intent</span><h3>Make the support<br /><em>feel invisible.</em></h3><p>The best prompt is the one that lets you look up. This prototype explores a calmer reading surface where the words are available without asking for all your attention.</p></div><div className="about-card"><span>02 / now</span><h3>Your scripts<br /><em>stay local.</em></h3><p>Scripts and preferences stay in your browser. Demo mode does not use a microphone. Live speech requires permission, and your browser may send audio to its recognition service. SpeTracker does not record or store raw audio.</p><div className="about-card-icon"><LockKeyhole size={18} /></div></div><div className="about-card about-card-lime"><span>03 / next</span><h3>Voice tracking,<br /><em>where supported.</em></h3><p>The UI is shaped for future speech alignment: spoken, current, upcoming, and unconfirmed word states are already distinct.</p><div className="about-card-icon"><Zap size={18} /></div></div></div><div className="about-footer-note"><span>SpeTracker prototype</span><span>Built for the moments before you begin.</span><a href="mailto:hello@spetracker.local">Say hello <ArrowUpRight size={14} /></a></div></div>
}

export default App
