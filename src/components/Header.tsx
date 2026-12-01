import { useEffect, useState } from 'react';
import { Monitor, BarChart3, Home, Wifi, WifiOff, Download, Check } from 'lucide-react';
import { SCHOOL } from '../lib/config';
import {
  getOfflineStatus,
  prepareFullOfflineMode,
  subscribeOfflineStatus,
  type OfflineStatus,
} from '../lib/nongLycheeAccess';
import type { Route } from '../App';

export function Logo({ size = 40 }: { size?: number }) {
  return <img src="/favicon.svg" width={size} height={size} alt="โลโก้น้องลิ้นจี่" />;
}

export function Header({ route }: { route: Route }) {
  const [status, setStatus] = useState<OfflineStatus | null>(null);
  const [caching, setCaching] = useState(false);
  const [justSynced, setJustSynced] = useState(false);

  useEffect(() => {
    const refresh = () => {
      void getOfflineStatus().then(setStatus);
    };
    refresh();
    return subscribeOfflineStatus(refresh);
  }, []);

  const cacheNow = async () => {
    setCaching(true);
    try {
      await prepareFullOfflineMode();
      setJustSynced(true);
      setTimeout(() => setJustSynced(false), 2500);
    } finally {
      setCaching(false);
    }
  };

  const link = (href: string, label: string, Icon: typeof Home, active: boolean) => (
    <a
      href={href}
      className={`btn ${active ? 'btn-primary' : 'btn-ghost'}`}
      aria-current={active ? 'page' : undefined}
    >
      <Icon size={16} aria-hidden /> <span className="hidden sm:inline">{label}</span>
    </a>
  );

  return (
    <header className="sticky top-0 z-20 border-b border-lychee-100 bg-white/85 backdrop-blur">
      <div className="mx-auto flex max-w-7xl items-center gap-3 px-4 py-3">
        <Logo />
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-base font-semibold leading-tight text-lychee-700 sm:text-lg">
            {SCHOOL.mascotName} AI Mascot
          </h1>
          <p className="truncate text-xs text-lychee-900/70">
            {SCHOOL.name} · สพป.น่าน เขต 1
          </p>
        </div>

        {status && (
          <button
            type="button"
            onClick={() => void cacheNow()}
            disabled={caching}
            className={`hidden items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition md:flex ${
              status.online
                ? 'bg-leaf-50 text-leaf-700 ring-1 ring-leaf-200 hover:bg-leaf-100'
                : 'bg-amber-50 text-amber-800 ring-1 ring-amber-200'
            }`}
            title="กดเพื่อโหลดเว็บและคลังความรู้เก็บไว้ใช้งานแบบออฟไลน์"
          >
            {status.online ? <Wifi size={13} aria-hidden /> : <WifiOff size={13} aria-hidden />}
            <span>{status.online ? 'ออนไลน์' : 'ออฟไลน์'}</span>
            <span className="text-[11px] opacity-75">· คลังในเครื่อง {status.chunkCount}</span>
            {justSynced ? (
              <Check size={13} className="text-leaf-600" aria-hidden />
            ) : (
              <Download size={12} className={caching ? 'animate-bounce' : 'opacity-70'} aria-hidden />
            )}
          </button>
        )}

        <nav className="flex gap-2" aria-label="เมนูหลัก">
          {link('#/', 'น้องลิ้นจี่', Home, route === 'home')}
          {link('#/kiosk', 'Smart Kiosk', Monitor, route === 'kiosk')}
          {link('#/dashboard', 'ผู้บริหาร', BarChart3, route === 'dashboard')}
        </nav>
      </div>
    </header>
  );
}
