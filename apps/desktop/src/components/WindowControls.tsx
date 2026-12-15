import { getCurrentWindow } from '@tauri-apps/api/window';
import { X, Minus, MoveUpRight } from 'lucide-react';

export function WindowControls({ onError }: { onError: (message: string) => void }) {
  async function control(action: 'close' | 'minimize' | 'fullscreen' | 'maximize') {
    try {
      const win = getCurrentWindow();
      if (action === 'close') await win.close();
      else if (action === 'minimize') await win.minimize();
      else if (action === 'maximize') await win.toggleMaximize();
      else await win.setFullscreen(!(await win.isFullscreen()));
    } catch {
      onError('창 제어를 완료하지 못했습니다. 다시 시도해 주세요.');
    }
  }
  return (
    <div className="traffic window-controls" role="group" aria-label="창 제어">
      <button
        type="button"
        className="window-close"
        aria-label="창 닫기"
        title="닫기"
        onClick={() => void control('close')}
      >
        <X size={9} strokeWidth={2.5} />
      </button>
      <button
        type="button"
        className="window-minimize"
        aria-label="창 최소화"
        title="최소화"
        onClick={() => void control('minimize')}
      >
        <Minus size={9} strokeWidth={2.5} />
      </button>
      <button
        type="button"
        className="window-expand"
        aria-label="창 확대 또는 복원"
        title="확대 / 복원 · Option 클릭: 전체 화면"
        onClick={(event) => void control(event.altKey ? 'fullscreen' : 'maximize')}
      >
        <MoveUpRight size={9} strokeWidth={2.5} />
      </button>
    </div>
  );
}
