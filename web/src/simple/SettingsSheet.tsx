// Settings opened from Simple mode: the same Settings view, in a sheet, without leaving the mode.
import { closeSettings } from '../actions.ts';
import { Settings } from '../views/Settings.tsx';
import { Sheet } from './Sheet.tsx';

export function SettingsSheet() {
  return (
    <Sheet title="Settings" onClose={closeSettings} testid="settings-sheet" tall bare>
      <Settings schedule={false} />
    </Sheet>
  );
}
