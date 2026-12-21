import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  ClipboardPaste,
  Download,
  Eraser,
  Folder as FolderIcon,
  FolderPlus,
  Hand,
  ImagePlus,
  Loader2,
  LogOut,
  Music,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Repeat,
  RotateCcw,
  Square,
  Timer,
  Trash2,
  User as UserIcon,
  X,
} from 'lucide-react';
import { api } from './api/client';
import { audioEngine, IDLE_PLAYHEAD, type PlayheadState } from './audio/engine';
import { AuthScreen } from './components/AuthScreen';
import {
  DaisyDoodle,
  MeadowCornerDoodle,
  PencilStripe,
  PoppyBranchDoodle,
} from './components/FloralDecor';
import { StaffNotation } from './components/StaffNotation';
import { StudentWorkspace } from './components/StudentWorkspace';
import {
  barCapacityQuarters,
  barTotalQuarters,
  makeEventId,
  midiToPitchName,
  type Bar,
  type DurationBase,
  type Folder,
  type FolderColor,
  type MusicEvent,
  type Snippet,
  type StaffType,
  type SystemConfig,
  type User,
} from './types/music';

const TIME_SIGS: { label: string; num: number; den: 2 | 4 | 8 | 16 }[] = [
  { label: '2/4', num: 2, den: 4 },
  { label: '3/4', num: 3, den: 4 },
  { label: '4/4', num: 4, den: 4 },
  { label: '6/8', num: 6, den: 8 },
  { label: '3/8', num: 3, den: 8 },
];

// Kompakte Schul-Klaviatur: G3 (55) .. C6 (84)
const PIANO_KEYS = Array.from({ length: 30 }, (_, i) => {
  const midi = 55 + i;
  const name = midiToPitchName(midi);
  return { midi, name, isSharp: name.includes('#') };
});

const FOLDER_COLORS: {
  id: FolderColor;
  dot: string;
  active: string;
  idle: string;
  badge: string;
}[] = [
  {
    id: 'green',
    dot: 'bg-[#55946D]',
    active: 'border-[#3B7451] bg-[#55946D] text-white',
    idle: 'border-[#B8D7C2] bg-[#EDF7F0] text-[#2F6344] hover:bg-[#DFF0E5]',
    badge: 'bg-[#E3F3E8] text-[#2F6344]',
  },
  {
    id: 'yellow',
    dot: 'bg-[#EBB844]',
    active: 'border-[#C48F1D] bg-[#EBB844] text-[#3B2A07]',
    idle: 'border-[#EBD28C] bg-[#FFF8DF] text-[#7A5409] hover:bg-[#FFF0C2]',
    badge: 'bg-[#FFF3C9] text-[#7A5409]',
  },
  {
    id: 'coral',
    dot: 'bg-[#E0735B]',
    active: 'border-[#B64C35] bg-[#E0735B] text-white',
    idle: 'border-[#ECC0B5] bg-[#FFF1ED] text-[#9C3B26] hover:bg-[#FDE2DA]',
    badge: 'bg-[#FDE6DF] text-[#9C3B26]',
  },
  {
    id: 'blue',
    dot: 'bg-[#5B8FB9]',
    active: 'border-[#3C6C92] bg-[#5B8FB9] text-white',
    idle: 'border-[#B5CFE3] bg-[#EDF5FB] text-[#2E5B80] hover:bg-[#DCEBF7]',
    badge: 'bg-[#E1EFF9] text-[#2E5B80]',
  },
  {
    id: 'lavender',
    dot: 'bg-[#9E80BC]',
    active: 'border-[#735494] bg-[#9E80BC] text-white',
    idle: 'border-[#D1C0E2] bg-[#F5EFFB] text-[#5B3E82] hover:bg-[#EAE0F6]',
    badge: 'bg-[#EFE6F9] text-[#5B3E82]',
  },
];

function folderStyle(color: FolderColor) {
  return FOLDER_COLORS.find((c) => c.id === color) ?? FOLDER_COLORS[0];
}

function isStudentRoute(): boolean {
  return window.location.pathname.replace(/\/+$/, '') === '/schueler';
}

function createEvent(duration_base: DurationBase, opts?: Partial<MusicEvent>): MusicEvent {
  return {
    id: makeEventId(),
    kind: opts?.kind ?? 'note',
    duration_base,
    dots: opts?.dots ?? 0,
    tuplet: opts?.tuplet ?? null,
    pitches: opts?.pitches ?? [],
    pitch_names: opts?.pitch_names ?? [],
    tie_to_next: opts?.tie_to_next ?? false,
    accent: opts?.accent ?? false,
    lyric: null,
  };
}

function recomputeBarStatuses(s: Snippet): Snippet {
  return {
    ...s,
    bars: s.bars.map((b, idx) => {
      const ts = b.time_signature_override ?? s.time_signature;
      const cap = barCapacityQuarters(ts);
      const tot = barTotalQuarters(b);
      let status: Bar['status'] = 'playable';
      if (b.events.length === 0) status = 'empty_bar';
      else if (Math.abs(tot - cap) < 1e-4) status = 'playable';
      else if (tot < cap) status = b.is_anacrusis ? 'playable' : 'incomplete';
      else status = 'overflow';
      return { ...b, bar_number: idx + 1, status };
    }),
  };
}

type FolderFilter = 'all' | 'unassigned' | string;

export const App: React.FC = () => {
  const [studentMode, setStudentMode] = useState<boolean>(() => isStudentRoute());

  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [regCodeRequired, setRegCodeRequired] = useState(true);
  const [config, setConfig] = useState<SystemConfig | null>(null);

  const [folders, setFolders] = useState<Folder[]>([]);
  const [activeFolder, setActiveFolder] = useState<FolderFilter>('all');
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [newFolderColor, setNewFolderColor] = useState<FolderColor>('green');

  const [snippets, setSnippets] = useState<Snippet[]>([]);
  const [current, setCurrent] = useState<Snippet | null>(null);
  const [history, setHistory] = useState<Snippet[]>([]);

  // Standardmäßig Vorführ-/Übungs-Modus (Bearbeitungsmodus ausgeblendet!)
  const [isEditing, setIsEditing] = useState(false);
  const [selectedBarIdx, setSelectedBarIdx] = useState<number>(0);
  const [selectedEventIdx, setSelectedEventIdx] = useState<number | null>(null);
  const [activePitch, setActivePitch] = useState<number>(60);
  const [chordMode, setChordMode] = useState<boolean>(false);

  const [loop, setLoop] = useState(false);
  const [playhead, setPlayhead] = useState<PlayheadState>(IDLE_PLAYHEAD);

  const [analyzing, setAnalyzing] = useState(false);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [error, setError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const saveTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const onPop = () => setStudentMode(isStudentRoute());
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const openStudentMode = () => {
    audioEngine.stop();
    window.history.pushState({}, '', '/schueler');
    setStudentMode(true);
  };

  const leaveStudentMode = () => {
    audioEngine.stop();
    window.history.pushState({}, '', '/');
    setStudentMode(false);
  };

  const loadUserData = useCallback(async () => {
    try {
      const [list, folderList] = await Promise.all([api.listSnippets(), api.listFolders()]);
      setSnippets(list);
      setFolders(folderList);
      setCurrent(list[0] ?? null);
      setHistory([]);
      setIsEditing(false);
      setSelectedBarIdx(0);
      setSelectedEventIdx(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void api.getConfig().then(setConfig).catch(() => {});
    void api
      .getMe()
      .then((me) => {
        setUser(me.user);
        setRegCodeRequired(me.registration_code_required);
        if (me.user) {
          void loadUserData();
          void audioEngine.preloadCoreSamples();
        }
      })
      .catch(() => {})
      .finally(() => setAuthReady(true));
    return audioEngine.subscribe(setPlayhead);
  }, [loadUserData]);

  const scheduleAutoSave = useCallback((updated: Snippet) => {
    if (saveTimerRef.current !== null) clearTimeout(saveTimerRef.current);
    setSaveState('saving');
    saveTimerRef.current = window.setTimeout(async () => {
      try {
        const saved = await api.updateSnippet(updated.id, {
          folder_id: updated.folder_id,
          title: updated.title,
          playback_mode: updated.playback_mode,
          staff_type: updated.staff_type,
          key_signature: updated.key_signature,
          time_signature: updated.time_signature,
          bpm: updated.bpm,
          count_in_bars: updated.count_in_bars,
          empty_bar_behavior: updated.empty_bar_behavior,
          bars: updated.bars,
        });
        setCurrent((cur) => (cur && cur.id === saved.id ? saved : cur));
        setSnippets((prev) => prev.map((x) => (x.id === saved.id ? saved : x)));
        setSaveState('saved');
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
        setSaveState('idle');
      }
    }, 350);
  }, []);

  const mutateCurrent = useCallback(
    (updater: (prev: Snippet) => Snippet) => {
      setCurrent((prev) => {
        if (!prev) return prev;
        setHistory((h) => [...h.slice(-20), prev]);
        const next = recomputeBarStatuses(updater(JSON.parse(JSON.stringify(prev))));
        scheduleAutoSave(next);
        return next;
      });
    },
    [scheduleAutoSave]
  );

  const selectedFolderForNew =
    activeFolder !== 'all' && activeFolder !== 'unassigned' ? activeFolder : null;

  const handleImageFile = useCallback(
    async (file: File | Blob) => {
      if (!user || studentMode) return;
      audioEngine.stop();
      setAnalyzing(true);
      setError(null);
      try {
        const created = await api.analyzeImage(file, 'auto', selectedFolderForNew);
        setCurrent(created);
        setHistory([]);
        setIsEditing(false);
        setSelectedBarIdx(0);
        setSelectedEventIdx(null);
        setSnippets((prev) => [created, ...prev.filter((s) => s.id !== created.id)].slice(0, 200));
        setSaveState('saved');
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setAnalyzing(false);
      }
    },
    [user, studentMode, selectedFolderForNew]
  );

  // Global Strg+V (Paste) überall auf der Seite (nur im Lehrpersonen-Modus!)
  useEffect(() => {
    if (!user || studentMode) return;
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of Array.from(items)) {
        if (item.type.startsWith('image/')) {
          const blob = item.getAsFile();
          if (blob) {
            e.preventDefault();
            void handleImageFile(blob);
            return;
          }
        }
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [user, studentMode, handleImageFile]);

  const appendEvents = useCallback(
    (eventsToAdd: MusicEvent[]) => {
      mutateCurrent((s) => {
        const bar = s.bars[selectedBarIdx] ?? s.bars[0];
        if (!bar) return s;
        const prepared = eventsToAdd.map((ev) =>
          ev.kind === 'note' && s.playback_mode === 'piano' && ev.pitches.length === 0
            ? { ...ev, pitches: [activePitch], pitch_names: [midiToPitchName(activePitch)] }
            : ev
        );
        bar.events.push(...prepared);
        return s;
      });
      setSelectedEventIdx(null);
    },
    [mutateCurrent, selectedBarIdx, activePitch]
  );

  const removeLastOrSelected = useCallback(() => {
    mutateCurrent((s) => {
      const bar = s.bars[selectedBarIdx];
      if (!bar || bar.events.length === 0) return s;
      if (selectedEventIdx !== null && selectedEventIdx < bar.events.length) {
        bar.events.splice(selectedEventIdx, 1);
      } else {
        bar.events.pop();
      }
      return s;
    });
    setSelectedEventIdx(null);
  }, [mutateCurrent, selectedBarIdx, selectedEventIdx]);

  const toggleDot = useCallback(() => {
    mutateCurrent((s) => {
      const bar = s.bars[selectedBarIdx];
      if (!bar || bar.events.length === 0) return s;
      const idx = selectedEventIdx ?? bar.events.length - 1;
      const ev = bar.events[idx];
      if (ev) ev.dots = ev.dots === 1 ? 0 : 1;
      return s;
    });
  }, [mutateCurrent, selectedBarIdx, selectedEventIdx]);

  const shiftPitch = useCallback(
    (delta: number) => {
      let nextMidi = activePitch + delta;
      mutateCurrent((s) => {
        const bar = s.bars[selectedBarIdx];
        if (!bar || bar.events.length === 0) return s;
        const idx = selectedEventIdx ?? bar.events.length - 1;
        const ev = bar.events[idx];
        if (!ev || ev.kind !== 'note') return s;
        const base = ev.pitches.length ? ev.pitches : [60];
        ev.pitches = base.map((p) => Math.max(48, Math.min(84, p + delta)));
        ev.pitch_names = ev.pitches.map(midiToPitchName);
        nextMidi = ev.pitches[ev.pitches.length - 1];
        return s;
      });
      const clamped = Math.max(48, Math.min(84, nextMidi));
      setActivePitch(clamped);
      void audioEngine.previewNote(clamped, 'piano');
    },
    [mutateCurrent, selectedBarIdx, selectedEventIdx, activePitch]
  );

  // Tastenkürzel (Leertaste immer, Noten-Tasten nur im Bearbeitungsmodus!)
  useEffect(() => {
    if (studentMode) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (!user || !current || analyzing) return;
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
      if (e.ctrlKey || e.metaKey) return;

      if (e.key === ' ') {
        e.preventDefault();
        if (playhead.isPlaying && playhead.itemId === current.id) audioEngine.stop();
        else void audioEngine.play(current, { loop });
        return;
      }

      if (!isEditing) return;

      if (e.key === '1') appendEvents([createEvent(1)]);
      else if (e.key === '2') appendEvents([createEvent(2)]);
      else if (e.key === '4') appendEvents([createEvent(4)]);
      else if (e.key === '8') appendEvents([createEvent(8)]);
      else if (e.key === '6') appendEvents([createEvent(16)]);
      else if (e.key.toLowerCase() === 'r') appendEvents([createEvent(4, { kind: 'rest' })]);
      else if (e.key === '.') toggleDot();
      else if (e.key === 'Backspace' || e.key === 'Delete') {
        e.preventDefault();
        removeLastOrSelected();
      } else if (e.key === 'ArrowUp' && current.playback_mode === 'piano') {
        e.preventDefault();
        shiftPitch(1);
      } else if (e.key === 'ArrowDown' && current.playback_mode === 'piano') {
        e.preventDefault();
        shiftPitch(-1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [studentMode, user, current, analyzing, isEditing, playhead, loop, appendEvents, toggleDot, removeLastOrSelected, shiftPitch]);

  const handlePianoClick = (midi: number) => {
    setActivePitch(midi);
    void audioEngine.previewNote(midi, 'piano');
    if (!current) return;
    const bar = current.bars[selectedBarIdx];
    if (bar && selectedEventIdx !== null && bar.events[selectedEventIdx]?.kind === 'note') {
      mutateCurrent((s) => {
        const ev = s.bars[selectedBarIdx].events[selectedEventIdx];
        if (chordMode) {
          const exists = ev.pitches.includes(midi);
          const next = exists
            ? ev.pitches.filter((p) => p !== midi)
            : [...ev.pitches, midi].sort((a, b) => a - b);
          ev.pitches = next.length > 0 ? next : [midi];
        } else {
          ev.pitches = [midi];
        }
        ev.pitch_names = ev.pitches.map(midiToPitchName);
        return s;
      });
    } else {
      appendEvents([createEvent(4, { pitches: [midi], pitch_names: [midiToPitchName(midi)] })]);
    }
  };

  const handleCreateEmpty = async () => {
    audioEngine.stop();
    const created = await api.createEmpty('clap', `Takt ${snippets.length + 1}`, selectedFolderForNew);
    setCurrent(created);
    setHistory([]);
    setIsEditing(true);
    setSelectedBarIdx(0);
    setSelectedEventIdx(null);
    setSnippets((prev) => [created, ...prev].slice(0, 200));
  };

  const handleCreateFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newFolderName.trim();
    if (!trimmed) return;
    try {
      const f = await api.createFolder(trimmed, newFolderColor);
      setFolders((prev) => [...prev, f]);
      setActiveFolder(f.id);
      setNewFolderName('');
      setCreatingFolder(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRenameActiveFolder = async (folder: Folder) => {
    const nextName = window.prompt('Neuer Ordnername:', folder.name);
    if (!nextName || !nextName.trim() || nextName.trim() === folder.name) return;
    try {
      const updated = await api.updateFolder(folder.id, { name: nextName.trim() });
      setFolders((prev) => prev.map((x) => (x.id === updated.id ? updated : x)));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDeleteActiveFolder = async (folder: Folder) => {
    if (!window.confirm(`Ordner „${folder.name}“ löschen? (Alle Takte darin bleiben erhalten!)`)) return;
    try {
      await api.deleteFolder(folder.id);
      setFolders((prev) => prev.filter((x) => x.id !== folder.id));
      setSnippets((prev) =>
        prev.map((s) => (s.folder_id === folder.id ? { ...s, folder_id: null } : s))
      );
      setCurrent((cur) => (cur && cur.folder_id === folder.id ? { ...cur, folder_id: null } : cur));
      setActiveFolder('all');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleReanalyze = async () => {
    if (!current?.image_url) return;
    audioEngine.stop();
    setAnalyzing(true);
    setError(null);
    try {
      const updated = await api.reanalyzeSnippet(current.id, 'auto');
      setCurrent(updated);
      setSnippets((prev) => prev.map((x) => (x.id === updated.id ? updated : x)));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setAnalyzing(false);
    }
  };

  const handleDeleteSnippet = async (id: string) => {
    audioEngine.stop();
    await api.deleteSnippet(id);
    const remaining = snippets.filter((s) => s.id !== id);
    setSnippets(remaining);
    if (current?.id === id) {
      setCurrent(remaining[0] ?? null);
      setIsEditing(false);
      setSelectedBarIdx(0);
      setSelectedEventIdx(null);
    }
  };

  const handleLogout = async () => {
    audioEngine.stop();
    await api.logout();
    setUser(null);
    setSnippets([]);
    setFolders([]);
    setCurrent(null);
    setIsEditing(false);
  };

  // Schüler:innen-Ansicht (ohne Login, direkt unter /schueler oder per Button)
  if (studentMode) {
    return <StudentWorkspace onBackToLogin={leaveStudentMode} />;
  }

  if (!authReady) {
    return (
      <div className="flex min-h-screen items-center justify-center text-[#7A6B57]">
        <Loader2 className="h-6 w-6 animate-spin text-[#4D8B67]" />
      </div>
    );
  }

  if (!user) {
    return (
      <AuthScreen
        registrationCodeRequired={regCodeRequired}
        onAuthenticated={(u) => {
          setUser(u);
          void loadUserData();
          void audioEngine.preloadCoreSamples();
        }}
        onOpenStudentMode={openStudentMode}
      />
    );
  }

  const isPlayingCurrent = Boolean(current && playhead.isPlaying && playhead.itemId === current.id);
  const isCountingIn = isPlayingCurrent && playhead.barNumber === 0 && playhead.countInTotal > 0;
  const currentBar = current ? current.bars[selectedBarIdx] ?? current.bars[0] : null;
  const activeTs = currentBar?.time_signature_override ?? current?.time_signature ?? { numerator: 4, denominator: 4 };
  const fillQ = currentBar ? barTotalQuarters(currentBar) : 0;
  const capQ = barCapacityQuarters(activeTs);

  const folderMap = new Map(folders.map((f) => [f.id, f]));
  const unassignedCount = snippets.filter((s) => !s.folder_id).length;
  const filteredSnippets = snippets.filter((s) => {
    if (activeFolder === 'all') return true;
    if (activeFolder === 'unassigned') return !s.folder_id;
    return s.folder_id === activeFolder;
  });
  const activeFolderObj =
    activeFolder !== 'all' && activeFolder !== 'unassigned' ? folderMap.get(activeFolder) ?? null : null;

  return (
    <div
      className="min-h-screen pb-14"
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        const f = e.dataTransfer.files?.[0];
        if (f && f.type.startsWith('image/')) void handleImageFile(f);
      }}
    >
      <PencilStripe />

      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void handleImageFile(f);
          e.target.value = '';
        }}
      />

      {/* Schulheft-Header */}
      <header className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 pt-5 pb-4">
        <div className="flex items-center gap-3">
          <DaisyDoodle className="h-11 w-11 shrink-0" />
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-[#2F2A24] sm:text-3xl">
              Notenheft
            </h1>
            <p className="text-xs font-semibold text-[#7A6B57]">
              Takt-Screenshot einfügen (
              <kbd className="rounded border border-[#D8CBB3] bg-[#FFFDF8] px-1.5 py-0.5 text-[11px]">
                Strg+V
              </kbd>
              ) &amp; gemeinsam klatschen
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={analyzing}
            className="school-btn inline-flex items-center gap-1.5 rounded-xl border-2 border-[#437857] bg-[#55946D] px-3.5 py-2 text-xs font-extrabold text-white shadow-[0_2px_0_#3A694C] hover:bg-[#49835F] disabled:opacity-50"
          >
            <ImagePlus className="h-4 w-4" />
            Screenshot laden
          </button>
          <button
            type="button"
            onClick={() => void handleCreateEmpty()}
            disabled={analyzing}
            className="school-btn inline-flex items-center gap-1.5 rounded-xl border-2 border-[#D7C6A5] bg-[#FFFDF8] px-3 py-2 text-xs font-bold text-[#5A4D3E] shadow-[0_2px_0_#DFD2B8] hover:bg-[#FFF6E0]"
          >
            <Plus className="h-4 w-4 text-[#D66853]" />
            Leerer Takt
          </button>

          {/* Konto-Anzeige & Abmelden */}
          <div className="ml-1 inline-flex items-center gap-1.5 rounded-xl border border-[#DFD2B8] bg-[#FFFDF8] px-2.5 py-1.5 text-xs font-bold text-[#5D5040]">
            <UserIcon className="h-3.5 w-3.5 text-[#5B8FB9]" />
            <span>{user.display_name}</span>
            <button
              type="button"
              onClick={() => void handleLogout()}
              className="ml-1 rounded-lg p-1 text-[#8E7F6B] hover:bg-[#FDECE8] hover:text-[#B84C35]"
              title="Abmelden"
            >
              <LogOut className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl space-y-5 px-4">
        {dragOver && (
          <div className="rounded-2xl border-2 border-dashed border-[#55946D] bg-[#EBF7EF] p-6 text-center text-sm font-bold text-[#2F6344]">
            Bild einfach hier loslassen – die Noten werden sofort erkannt!
          </div>
        )}

        {error && (
          <div className="flex items-center justify-between rounded-xl border-2 border-[#E39A87] bg-[#FFF0EC] px-4 py-2.5 text-xs font-bold text-[#9C3B26]">
            <span>{error}</span>
            <button onClick={() => setError(null)} className="ml-3 underline">
              Schließen
            </button>
          </div>
        )}

        {analyzing && (
          <div className="paper-card relative overflow-hidden rounded-2xl p-8 text-center">
            <PoppyBranchDoodle className="pointer-events-none absolute -top-2 right-3 h-16 w-28 opacity-80" />
            <Loader2 className="mx-auto mb-3 h-8 w-8 animate-spin text-[#4D8B67]" />
            <p className="font-serif-book text-lg font-bold text-[#2F2A24]">
              Noten werden aus deinem Ausschnitt gelesen…
            </p>
            <p className="mt-1 text-xs font-semibold text-[#7A6B57]">
              Einen kleinen Augenblick – Takte, Pausen und Lückentakte werden übertragen.
            </p>
          </div>
        )}

        {/* Start-Einfügefeld wenn Konto noch leer ist */}
        {!analyzing && !current && (
          <div
            onClick={() => fileInputRef.current?.click()}
            className="paper-card relative cursor-pointer overflow-hidden rounded-3xl border-dashed border-[#CBB896] p-10 text-center transition hover:border-[#5E9E75] hover:bg-[#FFFDF5]"
          >
            <PoppyBranchDoodle className="pointer-events-none absolute top-3 right-5 h-16 w-28 opacity-90" />
            <MeadowCornerDoodle className="pointer-events-none absolute bottom-3 left-5 h-14 w-24 opacity-90" />

            <div className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-2xl border-2 border-[#E6C775] bg-[#FFF4CE] text-[#A87616]">
              <ClipboardPaste className="h-7 w-7" />
            </div>
            <h2 className="text-xl font-bold text-[#2F2A24]">
              Takt-Screenshot hier einfügen
            </h2>
            <p className="mx-auto mt-1.5 max-w-md text-sm font-semibold text-[#6F6252]">
              Drücke einfach{' '}
              <kbd className="rounded-md border border-[#D8CBB3] bg-[#FAF2DF] px-2 py-0.5 text-xs">
                Strg + V
              </kbd>
              , ziehe ein Bild hierher oder klicke zum Hochladen.
            </p>
            {config && !config.groq_configured && (
              <p className="mt-3 text-xs font-semibold text-[#B54B34]">
                Hinweis: Noch kein GROQ_API_KEY in .env – es wird eine leere Takt-Vorlage geöffnet.
              </p>
            )}
          </div>
        )}

        {/* Haupt-Arbeitskarte für den aktiven Takt */}
        {!analyzing && current && (
          <section className="paper-card relative rounded-3xl p-4 sm:p-6">
            <MeadowCornerDoodle className="pointer-events-none absolute top-2 right-3 hidden h-12 w-20 opacity-70 sm:block" />

            {/* Kopfzeile: Takt-Name + 1-Klick-Ordner-Auswahl + Bearbeiten-Button */}
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2 pr-0 sm:pr-20">
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={current.title}
                  onChange={(e) => {
                    const val = e.target.value;
                    mutateCurrent((s) => ({ ...s, title: val }));
                  }}
                  placeholder="Name für diesen Takt…"
                  aria-label="Name des Takts"
                  className="font-serif-book w-full max-w-xs rounded-xl border-2 border-transparent bg-transparent px-2 py-1 text-xl font-bold text-[#2F2A24] transition hover:border-[#E5DAC4] hover:bg-[#FAF4E6] focus:border-[#55946D] focus:bg-[#FFFDF8] focus:outline-hidden"
                />

                {/* 1-Klick Ordner-Zuordnung */}
                {folders.length > 0 && (
                  <select
                    value={current.folder_id ?? ''}
                    onChange={(e) => {
                      const nextFid = e.target.value || null;
                      mutateCurrent((s) => ({ ...s, folder_id: nextFid }));
                    }}
                    aria-label="Ordner zuordnen"
                    title="Takt in Ordner einordnen"
                    className="rounded-xl border border-[#D8CBB3] bg-[#FAF4E6] px-2.5 py-1 text-xs font-bold text-[#5A4D3E] hover:border-[#B6A484] focus:border-[#55946D] focus:outline-hidden"
                  >
                    <option value="">📁 Ohne Ordner</option>
                    {folders.map((f) => (
                      <option key={f.id} value={f.id}>
                        📁 {f.name}
                      </option>
                    ))}
                  </select>
                )}

                {saveState === 'saving' && (
                  <span className="shrink-0 text-[11px] font-bold text-[#8E7F6B]">Speichert…</span>
                )}
                {saveState === 'saved' && (
                  <span className="shrink-0 text-[11px] font-bold text-[#5E9E75]">✓</span>
                )}
              </div>

              <button
                type="button"
                onClick={() => {
                  setIsEditing((prev) => !prev);
                  setSelectedEventIdx(null);
                }}
                className={`school-btn inline-flex items-center gap-1.5 rounded-xl border-2 px-3.5 py-1.5 text-xs font-extrabold transition ${
                  isEditing
                    ? 'border-[#336B4A] bg-[#468761] text-white shadow-[0_2px_0_#2A593D]'
                    : 'border-[#D8CBB3] bg-[#FFFDF8] text-[#4E4234] shadow-[0_2px_0_#DFD2B8] hover:bg-[#FFF5DC]'
                }`}
              >
                {isEditing ? <Check className="h-3.5 w-3.5" /> : <Pencil className="h-3.5 w-3.5 text-[#D66853]" />}
                {isEditing ? 'Fertig' : 'Bearbeiten'}
              </button>
            </div>

            {/* 1. Original-Ausschnitt (mit Washi-Tape) */}
            {current.image_url && (
              <div className="relative mb-5 rounded-2xl border-2 border-[#EAE0CB] bg-[#FAF5E9] p-3 pt-4">
                <div className="washi-tape absolute -top-2.5 left-1/2 h-5 w-24 -translate-x-1/2 -rotate-1 rounded-xs" />
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span className="text-[11px] font-extrabold uppercase tracking-wider text-[#8C7B63]">
                    Original-Ausschnitt
                  </span>
                  {isEditing && config?.groq_configured && (
                    <button
                      type="button"
                      onClick={() => void handleReanalyze()}
                      className="inline-flex items-center gap-1 rounded-lg border border-[#D8CBB3] bg-[#FFFDF8] px-2.5 py-1 text-[11px] font-bold text-[#5C4E3E] hover:bg-[#FFF5DC]"
                    >
                      <RefreshCw className="h-3 w-3" />
                      Nochmal erkennen
                    </button>
                  )}
                </div>
                <img
                  src={current.image_url}
                  alt={current.title}
                  className="mx-auto max-h-44 w-auto max-w-full rounded-xl border border-[#E5DAC4] bg-white p-1"
                />
              </div>
            )}

            {/* 2. Kompakte Abspiel-Leiste (1 Zeile auf Desktop, fixe Play/Stopp-Breite) */}
            <div className="mb-5 flex flex-wrap items-center gap-2 rounded-2xl border-2 border-[#CFE2D4] bg-[#F2F9F4] px-2.5 py-2 lg:flex-nowrap">
              <button
                type="button"
                onClick={() => {
                  if (isPlayingCurrent) {
                    audioEngine.stop();
                  } else {
                    void audioEngine.play(current, { loop });
                  }
                }}
                className={`school-btn inline-flex w-32 shrink-0 items-center justify-center gap-1.5 rounded-xl border-2 px-3 py-2 text-xs font-extrabold text-white ${
                  isPlayingCurrent
                    ? 'border-[#B84C35] bg-[#D66853] shadow-[0_3px_0_#A13E29] hover:bg-[#C65B46]'
                    : 'border-[#336B4A] bg-[#468761] shadow-[0_3px_0_#2A593D] hover:bg-[#3C7855]'
                }`}
              >
                {isPlayingCurrent ? (
                  <Square className="h-3.5 w-3.5 fill-current" />
                ) : (
                  <Play className="h-3.5 w-3.5 fill-current" />
                )}
                {isPlayingCurrent ? 'Stopp' : 'Abspielen'}
              </button>

              {/* Klatschen / Klavier */}
              <div className="inline-flex shrink-0 overflow-hidden rounded-xl border-2 border-[#D8CBB3] bg-[#FFFDF8] text-xs font-extrabold">
                <button
                  type="button"
                  onClick={() =>
                    mutateCurrent((s) => ({
                      ...s,
                      playback_mode: 'clap',
                    }))
                  }
                  className={`inline-flex items-center gap-1 px-2.5 py-1.5 transition ${
                    current.playback_mode === 'clap'
                      ? 'bg-[#EBB844] text-[#3B2A07]'
                      : 'text-[#6A5E4F] hover:bg-[#FAF3E3]'
                  }`}
                >
                  <Hand className="h-3.5 w-3.5" />
                  Klatschen
                </button>
                <button
                  type="button"
                  onClick={() =>
                    mutateCurrent((s) => ({
                      ...s,
                      playback_mode: 'piano',
                      staff_type: s.staff_type === 'rhythm_1line' ? 'treble_5line' : s.staff_type,
                    }))
                  }
                  className={`inline-flex items-center gap-1 border-l-2 border-[#D8CBB3] px-2.5 py-1.5 transition ${
                    current.playback_mode === 'piano'
                      ? 'bg-[#5B8FB9] text-white'
                      : 'text-[#6A5E4F] hover:bg-[#FAF3E3]'
                  }`}
                >
                  <Music className="h-3.5 w-3.5" />
                  Klavier
                </button>
              </div>

              {/* Tempo */}
              <div className="flex shrink-0 items-center gap-1.5 rounded-xl border-2 border-[#D8CBB3] bg-[#FFFDF8] px-2.5 py-1.5">
                <span className="text-[11px] font-bold text-[#7A6B57]">Tempo</span>
                <input
                  type="range"
                  min={40}
                  max={200}
                  step={2}
                  value={current.bpm}
                  onChange={(e) => {
                    const bpm = Number(e.target.value);
                    mutateCurrent((s) => ({ ...s, bpm }));
                  }}
                  className="h-1.5 w-20 cursor-pointer accent-[#468761]"
                />
                <span className="w-12 text-right font-mono text-[11px] font-extrabold text-[#2F2A24]">
                  {current.bpm} BPM
                </span>
              </div>

              {/* Loop & Vorzähler */}
              <button
                type="button"
                onClick={() => {
                  const next = !loop;
                  setLoop(next);
                  if (isPlayingCurrent) audioEngine.setLoop(next);
                }}
                className={`school-btn inline-flex shrink-0 items-center gap-1 rounded-xl border-2 px-2 py-1.5 text-xs font-bold ${
                  loop
                    ? 'border-[#8D6FB0] bg-[#EFE8F8] text-[#5C3F80]'
                    : 'border-[#D8CBB3] bg-[#FFFDF8] text-[#6A5E4F] hover:bg-[#FAF3E3]'
                }`}
              >
                <Repeat className="h-3.5 w-3.5" />
                Loop
              </button>

              <button
                type="button"
                onClick={() =>
                  mutateCurrent((s) => ({
                    ...s,
                    count_in_bars: s.count_in_bars > 0 ? 0 : 1,
                  }))
                }
                className={`school-btn inline-flex shrink-0 items-center gap-1 rounded-xl border-2 px-2 py-1.5 text-xs font-bold ${
                  current.count_in_bars > 0
                    ? 'border-[#5E9E75] bg-[#E3F3E8] text-[#2F6344]'
                    : 'border-[#D8CBB3] bg-[#FFFDF8] text-[#6A5E4F] hover:bg-[#FAF3E3]'
                }`}
              >
                <Timer className="h-3.5 w-3.5" />
                Vorzähler
              </button>

              <div className="hidden flex-1 lg:block" />

              {/* Download MP3 / WAV */}
              <div className="inline-flex shrink-0 items-center gap-1">
                <a
                  href={api.exportUrl(current.id, 'mp3', current.render_hash)}
                  download
                  className="inline-flex items-center gap-1 rounded-xl border-2 border-[#D8CBB3] bg-[#FFFDF8] px-2 py-1.5 text-xs font-bold text-[#4D4236] hover:bg-[#FFF5DC]"
                >
                  <Download className="h-3.5 w-3.5 text-[#D66853]" />
                  MP3
                </a>
                <a
                  href={api.exportUrl(current.id, 'wav', current.render_hash)}
                  download
                  className="inline-flex items-center gap-1 rounded-xl border-2 border-[#D8CBB3] bg-[#FFFDF8] px-2 py-1.5 text-xs font-bold text-[#4D4236] hover:bg-[#FFF5DC]"
                >
                  <Download className="h-3.5 w-3.5 text-[#5B8FB9]" />
                  WAV
                </a>
              </div>
            </div>

            {/* Großer, klarer Kinder-Vorzähler */}
            {isCountingIn && (
              <div className="mb-4 flex flex-wrap items-center justify-center gap-3 rounded-2xl border-2 border-[#EBB844] bg-[#FFF6CC] px-4 py-3 shadow-xs">
                <span className="text-sm font-extrabold uppercase tracking-wide text-[#8A5E0E]">
                  Einzählen:
                </span>
                <div className="flex items-center gap-2.5">
                  {Array.from({ length: playhead.countInTotal }, (_, i) => {
                    const num = i + 1;
                    const active = num === playhead.countInBeat;
                    const passed = playhead.countInBeat > num;
                    return (
                      <div
                        key={num}
                        className={`flex h-11 w-11 items-center justify-center rounded-full border-2 text-lg font-extrabold transition-all duration-75 ${
                          active
                            ? 'scale-120 border-[#B83924] bg-[#D6452E] text-white shadow-md'
                            : passed
                            ? 'border-[#5E9E75] bg-[#D9F0E1] text-[#2E6242]'
                            : 'border-[#DFC57A] bg-[#FFFDF8] text-[#9A7E3A]'
                        }`}
                      >
                        {num}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {current.warnings.length > 0 && (
              <div className="mb-4 rounded-xl border border-[#EBB844] bg-[#FFF9E3] px-3.5 py-2 text-xs font-bold text-[#8A5E0E]">
                {current.warnings.join(' · ')}
              </div>
            )}

            {/* 3. Notenzeile (VexFlow) */}
            <div className={isEditing ? 'mb-5' : ''}>
              {isEditing && (
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs font-bold text-[#6E604F]">
                  <div className="flex items-center gap-2">
                    <span className="rounded-full bg-[#E3F3E8] px-2.5 py-0.5 text-[#2F6344]">
                      Takt {selectedBarIdx + 1} ausgewählt ({Number(fillQ.toFixed(2))} / {Number(capQ.toFixed(2))} Viertel)
                    </span>
                    {selectedEventIdx !== null && (
                      <span className="rounded-full bg-[#FDE4DC] px-2 py-0.5 text-[11px] text-[#B54B34]">
                        Note #{selectedEventIdx + 1} markiert
                      </span>
                    )}
                  </div>
                  <span className="text-[11px] text-[#8A7B67]">
                    Takt anklicken zum Auswählen
                  </span>
                </div>
              )}

              <StaffNotation
                snippet={current}
                isEditing={isEditing}
                isPlaying={isPlayingCurrent}
                activeBarNumber={isPlayingCurrent ? playhead.barNumber : 0}
                activeEventId={isPlayingCurrent ? playhead.eventId : null}
                emptyBarBeat={isPlayingCurrent ? playhead.emptyBarBeat : 0}
                emptyBarTotal={isPlayingCurrent ? playhead.emptyBarTotal : 0}
                selectedBarIndex={isEditing ? selectedBarIdx : null}
                selectedEventIndex={isEditing ? selectedEventIdx : null}
                onSelectBar={(idx) => {
                  setSelectedBarIdx(idx);
                  setSelectedEventIdx(null);
                }}
                onSelectEvent={(bIdx, evIdx) => {
                  setSelectedBarIdx(bIdx);
                  setSelectedEventIdx(evIdx);
                }}
              />
            </div>

            {/* 4. Bearbeitungs-Baukasten (versteckt bis "Bearbeiten" geklickt wird) */}
            {isEditing && (
              <div className="space-y-3 rounded-2xl border-2 border-[#D7C9AE] bg-[#FAF4E6] p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      value={`${current.time_signature.numerator}/${current.time_signature.denominator}`}
                      onChange={(e) => {
                        const [num, den] = e.target.value.split('/').map(Number);
                        mutateCurrent((s) => ({
                          ...s,
                          time_signature: { numerator: num, denominator: den as 2 | 4 | 8 | 16 },
                        }));
                      }}
                      className="rounded-lg border-2 border-[#D8CBB3] bg-[#FFFDF8] px-2.5 py-1 text-xs font-extrabold text-[#3E352B]"
                      title="Taktart"
                    >
                      {TIME_SIGS.map((t) => (
                        <option key={t.label} value={t.label}>
                          {t.label}-Takt
                        </option>
                      ))}
                    </select>

                    <select
                      value={current.staff_type}
                      onChange={(e) =>
                        mutateCurrent((s) => ({
                          ...s,
                          staff_type: e.target.value as StaffType,
                        }))
                      }
                      className="rounded-lg border-2 border-[#D8CBB3] bg-[#FFFDF8] px-2.5 py-1 text-xs font-bold text-[#3E352B]"
                      title="Notensystem"
                    >
                      <option value="rhythm_1line">1 Linie (Rhythmus)</option>
                      <option value="treble_5line">5 Linien (Violin)</option>
                      <option value="bass_5line">5 Linien (Bass)</option>
                    </select>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        mutateCurrent((s) => {
                          s.bars.push({
                            bar_number: s.bars.length + 1,
                            status: 'empty_bar',
                            is_anacrusis: false,
                            time_signature_override: null,
                            repeat_start: false,
                            repeat_end: false,
                            repeat_count: 2,
                            validation_message: null,
                            events: [],
                          });
                          return s;
                        });
                        setSelectedBarIdx(current.bars.length);
                        setSelectedEventIdx(null);
                      }}
                      className="school-btn inline-flex items-center gap-1 rounded-lg border border-[#9CC0DC] bg-[#EAF3FA] px-2.5 py-1 text-xs font-bold text-[#2F5F86] hover:bg-[#DCEBF7]"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      Takt +
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        mutateCurrent((s) => {
                          const b = s.bars[selectedBarIdx];
                          if (b) b.events = [];
                          return s;
                        });
                        setSelectedEventIdx(null);
                      }}
                      className="school-btn inline-flex items-center gap-1 rounded-lg border border-[#D8CBB3] bg-[#FFFDF8] px-2.5 py-1 text-xs font-bold text-[#5D5040] hover:bg-[#FFF5DC]"
                    >
                      <Eraser className="h-3.5 w-3.5" />
                      Takt leeren
                    </button>

                    {current.bars.length > 1 && (
                      <button
                        type="button"
                        onClick={() => {
                          mutateCurrent((s) => {
                            s.bars.splice(selectedBarIdx, 1);
                            return s;
                          });
                          setSelectedBarIdx((i) => Math.max(0, i - 1));
                          setSelectedEventIdx(null);
                        }}
                        className="school-btn inline-flex items-center gap-1 rounded-lg border border-[#E8B1A2] bg-[#FFF0EC] px-2 py-1 text-xs font-bold text-[#AD442E] hover:bg-[#FDE2DA]"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Takt weg
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={history.length === 0}
                      onClick={() => {
                        if (history.length === 0) return;
                        const prev = history[history.length - 1];
                        setHistory((h) => h.slice(0, -1));
                        setCurrent(prev);
                        scheduleAutoSave(prev);
                      }}
                      className="school-btn inline-flex items-center gap-1 rounded-lg border border-[#D8CBB3] bg-[#FFFDF8] px-2 py-1 text-xs font-bold text-[#5D5040] hover:bg-[#FFF5DC] disabled:opacity-40"
                      title="Rückgängig"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                {/* Farbige Noten- & Rhythmus-Bausteine */}
                <div className="flex flex-wrap gap-1.5">
                  {[
                    { label: '𝅝 Ganze', cls: 'border-[#9CC0DC] bg-[#EEF6FC] text-[#2B567A]', fn: () => appendEvents([createEvent(1)]) },
                    { label: '𝅗𝅥 Halbe', cls: 'border-[#9CC0DC] bg-[#EEF6FC] text-[#2B567A]', fn: () => appendEvents([createEvent(2)]) },
                    { label: '♩ Viertel', cls: 'border-[#9CC0DC] bg-[#EEF6FC] text-[#2B567A]', fn: () => appendEvents([createEvent(4)]) },
                    { label: '♪ Achtel', cls: 'border-[#9CC0DC] bg-[#EEF6FC] text-[#2B567A]', fn: () => appendEvents([createEvent(8)]) },
                    { label: '𝅘𝅥𝅯 16tel', cls: 'border-[#9CC0DC] bg-[#EEF6FC] text-[#2B567A]', fn: () => appendEvents([createEvent(16)]) },
                    { label: '♫ 2×Achtel', cls: 'border-[#E6C36B] bg-[#FFF6D8] text-[#7D570B]', fn: () => appendEvents([createEvent(8), createEvent(8)]) },
                    { label: '♬ 4×16tel', cls: 'border-[#E6C36B] bg-[#FFF6D8] text-[#7D570B]', fn: () => appendEvents([createEvent(16), createEvent(16), createEvent(16), createEvent(16)]) },
                    { label: '♪𝅘𝅥𝅯𝅘𝅥𝅯', cls: 'border-[#E6C36B] bg-[#FFF6D8] text-[#7D570B]', fn: () => appendEvents([createEvent(8), createEvent(16), createEvent(16)]) },
                    { label: '𝅘𝅥𝅯𝅘𝅥𝅯♪', cls: 'border-[#E6C36B] bg-[#FFF6D8] text-[#7D570B]', fn: () => appendEvents([createEvent(16), createEvent(16), createEvent(8)]) },
                    {
                      label: '3×♪ Triole',
                      cls: 'border-[#C5B0DF] bg-[#F4EEFA] text-[#5B3E82]',
                      fn: () =>
                        appendEvents([
                          createEvent(8, { tuplet: { actual: 3, normal: 2 } }),
                          createEvent(8, { tuplet: { actual: 3, normal: 2 } }),
                          createEvent(8, { tuplet: { actual: 3, normal: 2 } }),
                        ]),
                    },
                    { label: '𝄽 Pause', cls: 'border-[#9FC4AA] bg-[#ECF7EF] text-[#2E6242]', fn: () => appendEvents([createEvent(4, { kind: 'rest' })]) },
                    { label: '𝄾 Achtelpause', cls: 'border-[#9FC4AA] bg-[#ECF7EF] text-[#2E6242]', fn: () => appendEvents([createEvent(8, { kind: 'rest' })]) },
                    { label: '· Punkt', cls: 'border-[#D8CBB3] bg-[#FFFDF8] text-[#4E4234]', fn: toggleDot },
                    { label: '⌫ Weg', cls: 'border-[#E5A797] bg-[#FFF0EC] text-[#AD442E]', fn: removeLastOrSelected },
                  ].map((btn) => (
                    <button
                      key={btn.label}
                      type="button"
                      onClick={btn.fn}
                      className={`school-btn rounded-xl border-2 px-2.5 py-1.5 text-xs font-extrabold shadow-[0_2px_0_rgba(0,0,0,0.06)] hover:brightness-97 ${btn.cls}`}
                    >
                      {btn.label}
                    </button>
                  ))}
                </div>

                {/* Mini-Schulklaviatur nur im Klavier-Modus */}
                {current.playback_mode === 'piano' && (
                  <div className="border-t border-[#E4D8C1] pt-3">
                    <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="font-bold text-[#5D5040]">
                        Klaviatur (Ton: <span className="text-[#36648A]">{midiToPitchName(activePitch)}</span>)
                      </span>
                      <label className="inline-flex cursor-pointer items-center gap-1.5 font-bold text-[#5D5040]">
                        <input
                          type="checkbox"
                          checked={chordMode}
                          onChange={(e) => setChordMode(e.target.checked)}
                          className="rounded accent-[#5B8FB9]"
                        />
                        Zweiklang / Intervall
                      </label>
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {PIANO_KEYS.map((k) => {
                        const active = activePitch === k.midi;
                        return (
                          <button
                            key={k.midi}
                            type="button"
                            onClick={() => handlePianoClick(k.midi)}
                            className={`school-btn rounded-lg border px-1.5 py-2 text-[10px] font-extrabold ${
                              k.isSharp
                                ? active
                                  ? 'border-[#36648A] bg-[#5B8FB9] text-white'
                                  : 'border-[#3D362E] bg-[#453D34] text-[#FAF5EB] hover:bg-[#5B5146]'
                                : active
                                ? 'border-[#E0A92D] bg-[#FFF0B8] text-[#6B4808]'
                                : 'border-[#D7CBB4] bg-[#FFFDF8] text-[#3B332A] hover:bg-[#F5ECD9]'
                            }`}
                          >
                            {k.name}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}
          </section>
        )}

        {/* Meine Takte mit farbigen Schulheft-Ordnern */}
        {(snippets.length > 0 || folders.length > 0) && (
          <section className="pt-2">
            {/* Ordner-Registerkarten */}
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setActiveFolder('all')}
                  className={`school-btn inline-flex items-center gap-1.5 rounded-full border-2 px-3 py-1 text-xs font-extrabold transition ${
                    activeFolder === 'all'
                      ? 'border-[#4D4234] bg-[#4D4234] text-white'
                      : 'border-[#DFD2B8] bg-[#FFFDF8] text-[#5D5040] hover:bg-[#FAF3E3]'
                  }`}
                >
                  Alle ({snippets.length})
                </button>

                {folders.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setActiveFolder('unassigned')}
                    className={`school-btn inline-flex items-center gap-1.5 rounded-full border-2 px-3 py-1 text-xs font-bold transition ${
                      activeFolder === 'unassigned'
                        ? 'border-[#8C7B63] bg-[#8C7B63] text-white'
                        : 'border-[#DFD2B8] bg-[#FFFDF8] text-[#7A6B57] hover:bg-[#FAF3E3]'
                    }`}
                  >
                    Ohne Ordner ({unassignedCount})
                  </button>
                )}

                {folders.map((f) => {
                  const st = folderStyle(f.color);
                  const count = snippets.filter((s) => s.folder_id === f.id).length;
                  const isSel = activeFolder === f.id;
                  return (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setActiveFolder(f.id)}
                      className={`school-btn inline-flex items-center gap-1.5 rounded-full border-2 px-3 py-1 text-xs font-extrabold transition ${
                        isSel ? st.active : st.idle
                      }`}
                    >
                      <FolderIcon className="h-3.5 w-3.5" />
                      {f.name} ({count})
                    </button>
                  );
                })}

                <button
                  type="button"
                  onClick={() => setCreatingFolder((v) => !v)}
                  className="school-btn inline-flex items-center gap-1 rounded-full border-2 border-dashed border-[#CBB896] bg-[#FFFDF8] px-3 py-1 text-xs font-bold text-[#6E604F] hover:border-[#55946D] hover:text-[#2F6344]"
                >
                  <FolderPlus className="h-3.5 w-3.5" />
                  Ordner +
                </button>
              </div>

              {/* Aktionen für aktuell gewählten Ordner */}
              {activeFolderObj && (
                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                  {filteredSnippets.length > 0 && (
                    <>
                      <a
                        href={api.folderExportUrl(activeFolderObj.id, 'mp3')}
                        download
                        className="inline-flex items-center gap-1 rounded-lg border border-[#B8D7C2] bg-[#EDF7F0] px-2.5 py-1 font-bold text-[#2F6344] hover:bg-[#DFF0E5]"
                        title="Alle Takte in diesem Ordner als MP3-ZIP herunterladen"
                      >
                        <Download className="h-3 w-3" />
                        Ordner MP3 (.zip)
                      </a>
                      <a
                        href={api.folderExportUrl(activeFolderObj.id, 'wav')}
                        download
                        className="inline-flex items-center gap-1 rounded-lg border border-[#B5CFE3] bg-[#EDF5FB] px-2.5 py-1 font-bold text-[#2E5B80] hover:bg-[#DCEBF7]"
                        title="Alle Takte in diesem Ordner als WAV-ZIP herunterladen"
                      >
                        <Download className="h-3 w-3" />
                        Ordner WAV (.zip)
                      </a>
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleRenameActiveFolder(activeFolderObj)}
                    className="inline-flex items-center gap-1 rounded-lg border border-[#D8CBB3] bg-[#FFFDF8] px-2 py-1 font-bold text-[#5D5040] hover:bg-[#FFF5DC]"
                  >
                    <Pencil className="h-3 w-3" />
                    Umbenennen
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDeleteActiveFolder(activeFolderObj)}
                    className="inline-flex items-center gap-1 rounded-lg border border-[#E8B1A2] bg-[#FFF0EC] px-2 py-1 font-bold text-[#AD442E] hover:bg-[#FDE2DA]"
                    title="Ordner entfernen (Takte bleiben erhalten)"
                  >
                    <Trash2 className="h-3 w-3" />
                    Ordner löschen
                  </button>
                </div>
              )}
            </div>

            {/* Inline-Formular: Neuen Ordner anlegen */}
            {creatingFolder && (
              <form
                onSubmit={handleCreateFolder}
                className="mb-3 flex flex-wrap items-center gap-2 rounded-2xl border-2 border-[#DFD2B8] bg-[#FFFDF8] p-3"
              >
                <input
                  type="text"
                  autoFocus
                  required
                  maxLength={80}
                  placeholder="Ordnername (z. B. 3/4-Takt oder Klasse 4a)"
                  value={newFolderName}
                  onChange={(e) => setNewFolderName(e.target.value)}
                  className="min-w-52 flex-1 rounded-xl border-2 border-[#D8CBB3] bg-[#FAF4E6] px-3 py-1.5 text-xs font-bold text-[#2F2A24] focus:border-[#55946D] focus:bg-white focus:outline-hidden"
                />
                <div className="flex items-center gap-1.5">
                  {FOLDER_COLORS.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => setNewFolderColor(c.id)}
                      className={`h-6 w-6 rounded-full ${c.dot} transition ${
                        newFolderColor === c.id ? 'scale-115 ring-2 ring-[#2F2A24] ring-offset-2' : 'opacity-75 hover:opacity-100'
                      }`}
                      title={`Farbe ${c.id}`}
                    />
                  ))}
                </div>
                <button
                  type="submit"
                  className="school-btn rounded-xl border-2 border-[#336B4A] bg-[#468761] px-3.5 py-1.5 text-xs font-extrabold text-white hover:bg-[#3C7855]"
                >
                  Anlegen
                </button>
                <button
                  type="button"
                  onClick={() => setCreatingFolder(false)}
                  className="rounded-lg p-1.5 text-[#8E7F6B] hover:bg-[#FAF4E6]"
                >
                  <X className="h-4 w-4" />
                </button>
              </form>
            )}

            {/* Takte-Grid */}
            {filteredSnippets.length === 0 ? (
              <div className="rounded-2xl border-2 border-dashed border-[#DFD2B8] bg-[#FFFDF8]/70 p-6 text-center text-xs font-bold text-[#8A7B67]">
                In diesem Ordner sind noch keine Takte. Oben neben dem Titel kannst du jeden Takt in diesen Ordner einordnen – oder direkt einen neuen einfügen.
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
                {filteredSnippets.map((s) => {
                  const isSel = current?.id === s.id;
                  const fObj = s.folder_id ? folderMap.get(s.folder_id) : null;
                  return (
                    <div
                      key={s.id}
                      onClick={() => {
                        audioEngine.stop();
                        setCurrent(s);
                        setHistory([]);
                        setIsEditing(false);
                        setSelectedBarIdx(0);
                        setSelectedEventIdx(null);
                      }}
                      className={`group flex cursor-pointer flex-col overflow-hidden rounded-2xl border-2 bg-[#FFFDF8] transition ${
                        isSel
                          ? 'border-[#5E9E75] ring-2 ring-[#C5E5CF]'
                          : 'border-[#E4D8C1] hover:border-[#C5B495]'
                      }`}
                    >
                      <div className="flex h-16 items-center justify-center bg-[#FAF4E6] p-1.5">
                        {s.image_url ? (
                          <img
                            src={s.image_url}
                            alt={s.title}
                            className="max-h-full max-w-full rounded object-contain"
                          />
                        ) : (
                          <Music className="h-6 w-6 text-[#CBBBA0]" />
                        )}
                      </div>
                      <div className="flex items-start justify-between gap-1 px-2.5 py-2">
                        <div className="min-w-0">
                          <div className="truncate text-xs font-extrabold text-[#383027]">{s.title}</div>
                          <div className="text-[10px] font-bold text-[#857764]">
                            {s.time_signature.numerator}/{s.time_signature.denominator} · {s.bars.length} Takte ·{' '}
                            {s.playback_mode === 'piano' ? 'Klavier' : 'Klatschen'}
                          </div>
                          {fObj && activeFolder === 'all' && (
                            <span
                              className={`mt-1 inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[9px] font-extrabold ${
                                folderStyle(fObj.color).badge
                              }`}
                            >
                              <FolderIcon className="h-2.5 w-2.5" />
                              <span className="max-w-24 truncate">{fObj.name}</span>
                            </span>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleDeleteSnippet(s.id);
                          }}
                          className="rounded-lg p-1 text-[#A89A85] hover:bg-[#FDECE8] hover:text-[#B84C35]"
                          title="Entfernen"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        )}
      </main>
    </div>
  );
};

export default App;
