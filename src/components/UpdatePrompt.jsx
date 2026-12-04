import { useEffect, useState } from 'react';
import { RefreshCw, Sparkles } from 'lucide-react';
import { applyUpdate, watchNewVersion } from '../lib/appUpdate.js';
import { Button, Modal } from './ui.jsx';

// Okienko „Nowa wersja aplikacji” – tylko gdy nowa wersja weszła w trakcie korzystania z aplikacji albo otwarta kopia
// nie jest odświeżona. „Później” ukrywa je dla tej wersji do końca sesji karty (kolejna nowsza wersja – znowu).
const DISMISS_KEY = 'fintrack-update-dismissed';

export default function UpdatePrompt() {
  const [build, setBuild] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(
    () =>
      watchNewVersion((b) => {
        let dismissed = null;
        try {
          dismissed = sessionStorage.getItem(DISMISS_KEY);
        } catch {
          // bez sessionStorage
        }
        if (dismissed !== b) setBuild(b);
      }),
    [],
  );
  const later = () => {
    try {
      sessionStorage.setItem(DISMISS_KEY, build);
    } catch {
      // bez sessionStorage – okienko wróci przy kolejnym sprawdzeniu
    }
    setBuild(null);
  };
  return (
    <Modal
      open={!!build}
      onClose={later}
      title="Nowa wersja aplikacji"
      footer={
        <>
          <Button onClick={later}>Później</Button>
          <Button
            variant="primary"
            icon={RefreshCw}
            disabled={busy}
            onClick={() => {
              setBusy(true);
              applyUpdate();
            }}
          >
            {busy ? 'Odświeżam…' : 'Odśwież'}
          </Button>
        </>
      }
    >
      <div className="flex items-start gap-3 text-sm">
        <Sparkles size={20} className="mt-0.5 shrink-0 text-blue-600 dark:text-blue-400" />
        <p>Dostępna jest nowsza wersja FinTrack. Odśwież, aby korzystać z najnowszych zmian – Twoje dane zostaną zachowane.</p>
      </div>
    </Modal>
  );
}
