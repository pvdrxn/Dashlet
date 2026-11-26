import { LocalNotesModule } from '../../components/notes/LocalNotesModule';

export function NotesView() {
  return (
    <div className="h-full w-full bg-[#111112] pl-4 pr-6 py-6 overflow-hidden select-none">
      <div className="h-full w-full rounded-2xl border border-[#2E2E33] border-t-white/[0.09] bg-[#1A1A1D] overflow-hidden shadow-[0_4px_20px_rgba(0,0,0,0.45)]">
        <LocalNotesModule className="!border-0 !rounded-none !shadow-none" />
      </div>
    </div>
  );
}

export default NotesView;
