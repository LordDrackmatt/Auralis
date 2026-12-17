import { useState } from 'react';
import { X } from 'lucide-react';

interface PlaylistModalProps {
  initialName?: string;
  initialDescription?: string;
  mode: 'create' | 'edit';
  onClose: () => void;
  onSave: (name: string, description: string) => void;
}

export function PlaylistModal({
  initialName = '',
  initialDescription = '',
  mode,
  onClose,
  onSave,
}: PlaylistModalProps) {
  const [name, setName] = useState(initialName);
  const [description, setDescription] = useState(initialDescription);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    onSave(name.trim(), description.trim());
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-[#16161c] border border-zinc-800 rounded-xl shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4 border-b border-zinc-800">
          <h2 className="text-base font-semibold text-white">
            {mode === 'create' ? 'Nueva playlist' : 'Editar playlist'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar ventana"
            className="p-1.5 text-zinc-400 hover:text-white rounded-md"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          <div className="space-y-1.5">
            <label htmlFor="playlist-name" className="block text-xs font-medium text-zinc-300">
              Nombre
            </label>
            <input
              id="playlist-name"
              type="text"
              required
              maxLength={140}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Ej. Sesiones de estudio"
              className="w-full px-3.5 py-2.5 text-sm bg-zinc-900 border border-zinc-700 rounded-lg text-white placeholder-zinc-500 focus:outline-none focus:border-[#1db954]"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="playlist-desc" className="block text-xs font-medium text-zinc-300">
              Descripción
            </label>
            <textarea
              id="playlist-desc"
              rows={3}
              maxLength={500}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Describe el ambiente o selección musical..."
              className="w-full px-3.5 py-2.5 text-sm bg-zinc-900 border border-zinc-700 rounded-lg text-white placeholder-zinc-500 focus:outline-none focus:border-[#1db954] resize-none"
            />
          </div>

          <div className="flex items-center justify-end gap-2.5 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-medium text-zinc-300 hover:text-white rounded-lg"
            >
              Cancelar
            </button>
            <button
              type="submit"
              className="px-5 py-2 text-xs font-semibold bg-[#1db954] text-black rounded-lg hover:bg-[#1ed760] transition-colors"
            >
              {mode === 'create' ? 'Crear playlist' : 'Guardar cambios'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
