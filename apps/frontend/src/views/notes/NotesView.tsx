import { LocalNotesModule } from '../../components/notes/LocalNotesModule';

export function NotesView() {
  return (
    <div className="h-full w-full bg-[#111112] pl-4 pr-6 py-4 overflow-hidden select-none">
      <LocalNotesModule />
    </div>
  );
}

export default NotesView;
