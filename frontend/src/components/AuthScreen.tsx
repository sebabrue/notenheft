import React, { useState } from 'react';
import { GraduationCap, KeyRound, Loader2, LogIn, UserPlus } from 'lucide-react';
import { api } from '../api/client';
import type { User } from '../types/music';
import { DaisyDoodle, MeadowCornerDoodle, PencilStripe, PoppyBranchDoodle } from './FloralDecor';

interface AuthScreenProps {
  registrationCodeRequired: boolean;
  onAuthenticated: (user: User) => void;
  onOpenStudentMode: () => void;
}

export const AuthScreen: React.FC<AuthScreenProps> = ({
  registrationCodeRequired,
  onAuthenticated,
  onOpenStudentMode,
}) => {
  const [tab, setTab] = useState<'login' | 'register'>('login');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [regCode, setRegCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const user =
        tab === 'login'
          ? await api.login(username, password)
          : await api.register(username, password, regCode);
      onAuthenticated(user);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-screen flex-col">
      <PencilStripe />
      <div className="flex flex-1 items-center justify-center px-4 py-10">
        <div className="paper-card relative w-full max-w-md overflow-hidden rounded-3xl p-7 sm:p-8">
          <PoppyBranchDoodle className="pointer-events-none absolute -top-1 right-2 h-14 w-24 opacity-85" />
          <MeadowCornerDoodle className="pointer-events-none absolute -bottom-1 left-2 h-12 w-20 opacity-80" />

          <div className="mb-6 flex items-center gap-3">
            <DaisyDoodle className="h-12 w-12 shrink-0" />
            <div>
              <h1 className="text-2xl font-bold text-[#2F2A24]">Notenheft</h1>
              <p className="text-xs font-semibold text-[#7A6B57]">
                Dein persönliches Musik- &amp; Rhythmus-Heft
              </p>
            </div>
          </div>

          {/* Schüler:innen-Schnellzugang ohne Login */}
          <button
            type="button"
            onClick={onOpenStudentMode}
            className="school-btn mb-5 flex w-full items-center justify-center gap-2 rounded-2xl border-2 border-[#E2B543] bg-[#FFF5CC] px-4 py-3 text-sm font-extrabold text-[#6E4D08] shadow-[0_3px_0_#DEC068] hover:bg-[#FFEFB3]"
          >
            <GraduationCap className="h-5 w-5 text-[#C58311]" />
            Schüler:innen-Modus – Eigene Takte bauen
          </button>

          <div className="mb-5 flex items-center gap-3 text-[11px] font-bold uppercase tracking-wider text-[#9A8B76]">
            <span className="h-px flex-1 bg-[#E5DAC4]" />
            Lehrpersonen-Anmeldung
            <span className="h-px flex-1 bg-[#E5DAC4]" />
          </div>

          {/* Tabs */}
          <div className="mb-5 grid grid-cols-2 overflow-hidden rounded-xl border-2 border-[#DFD2B8] bg-[#FAF4E6] text-xs font-extrabold">
            <button
              type="button"
              onClick={() => {
                setTab('login');
                setError(null);
              }}
              className={`inline-flex items-center justify-center gap-1.5 py-2.5 transition ${
                tab === 'login'
                  ? 'bg-[#55946D] text-white'
                  : 'text-[#6A5E4F] hover:bg-[#F3E9D4]'
              }`}
            >
              <LogIn className="h-3.5 w-3.5" />
              Anmelden
            </button>
            <button
              type="button"
              onClick={() => {
                setTab('register');
                setError(null);
              }}
              className={`inline-flex items-center justify-center gap-1.5 border-l-2 border-[#DFD2B8] py-2.5 transition ${
                tab === 'register'
                  ? 'bg-[#5B8FB9] text-white'
                  : 'text-[#6A5E4F] hover:bg-[#F3E9D4]'
              }`}
            >
              <UserPlus className="h-3.5 w-3.5" />
              Neues Konto
            </button>
          </div>

          {error && (
            <div className="mb-4 rounded-xl border-2 border-[#E39A87] bg-[#FFF0EC] px-3.5 py-2 text-xs font-bold text-[#9C3B26]">
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <label className="block text-xs">
              <span className="mb-1 block font-bold text-[#5A4E40]">Benutzername</span>
              <input
                type="text"
                required
                autoFocus
                autoComplete="username"
                placeholder="Benutzernamen eingeben"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                className="w-full rounded-xl border-2 border-[#D8CBB3] bg-[#FFFDF8] px-3.5 py-2.5 text-sm font-semibold text-[#2F2A24] focus:border-[#55946D] focus:outline-hidden"
              />
            </label>

            <label className="block text-xs">
              <span className="mb-1 block font-bold text-[#5A4E40]">Passwort</span>
              <input
                type="password"
                required
                autoComplete={tab === 'login' ? 'current-password' : 'new-password'}
                placeholder="Passwort eingeben"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full rounded-xl border-2 border-[#D8CBB3] bg-[#FFFDF8] px-3.5 py-2.5 text-sm font-semibold text-[#2F2A24] focus:border-[#55946D] focus:outline-hidden"
              />
            </label>

            {tab === 'register' && registrationCodeRequired && (
              <label className="block text-xs">
                <span className="mb-1 flex items-center gap-1 font-bold text-[#5A4E40]">
                  <KeyRound className="h-3.5 w-3.5 text-[#D66853]" />
                  Registrierungs-Code
                </span>
                <input
                  type="text"
                  required
                  placeholder="Schul-Code eingeben"
                  value={regCode}
                  onChange={(e) => setRegCode(e.target.value)}
                  className="w-full rounded-xl border-2 border-[#D8CBB3] bg-[#FFFDF8] px-3.5 py-2.5 text-sm font-semibold text-[#2F2A24] focus:border-[#5B8FB9] focus:outline-hidden"
                />
              </label>
            )}

            <button
              type="submit"
              disabled={busy}
              className={`school-btn mt-2 flex w-full items-center justify-center gap-2 rounded-xl border-2 py-2.5 text-sm font-extrabold text-white disabled:opacity-50 ${
                tab === 'login'
                  ? 'border-[#336B4A] bg-[#468761] shadow-[0_3px_0_#2A593D] hover:bg-[#3C7855]'
                  : 'border-[#3B6B91] bg-[#5B8FB9] shadow-[0_3px_0_#315A7A] hover:bg-[#4E80A8]'
              }`}
            >
              {busy && <Loader2 className="h-4 w-4 animate-spin" />}
              {tab === 'login' ? 'Heft öffnen' : 'Konto erstellen'}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
};
