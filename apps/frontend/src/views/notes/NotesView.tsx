import { LocalNotesModule } from '../../components/notes/LocalNotesModule';

export function NotesView() {
  return (
    <div className="h-full w-full bg-[#0D111A] pl-4 pr-6 py-6 overflow-hidden select-none">
      <div className="h-full w-full rounded-2xl border border-[#232B3B] bg-[#141A26] overflow-hidden shadow-2xl">
        <LocalNotesModule className="!border-0 !rounded-none !shadow-none" />
      </div>
    </div>
  );
}

export default NotesView;
