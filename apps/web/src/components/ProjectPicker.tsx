import React, { useEffect, useState } from 'react';
import { Folder } from 'lucide-react';
import { createProject, useProjects } from '../lib/projects';

const NEW_PROJECT = '__new__';

interface ProjectPickerProps {
  value: string;
  onChange: (projectId: string) => void;
  disabled?: boolean;
}

/** Chooses which project an upload is filed under, and can start a new one. */
export const ProjectPicker: React.FC<ProjectPickerProps> = ({ value, onChange, disabled }) => {
  const { projects, loaded, reload } = useProjects(true);
  const [error, setError] = useState<string | null>(null);

  // A remembered project that was deleted since should not stay selected.
  useEffect(() => {
    if (loaded && value && !projects.some((project) => project.id === value)) {
      onChange('');
    }
  }, [loaded, projects, value, onChange]);

  const handleChange = async (next: string) => {
    setError(null);
    if (next !== NEW_PROJECT) {
      onChange(next);
      return;
    }
    const name = window.prompt('Name for the new project');
    if (!name?.trim()) return;
    try {
      const project = await createProject(name.trim());
      await reload();
      onChange(project.id);
    } catch (createError) {
      setError(createError instanceof Error ? createError.message : 'Could not create the project.');
    }
  };

  return (
    <div className="flex items-center gap-3">
      <div className="p-2 bg-gray-100 dark:bg-gray-700 rounded-lg text-gray-500 dark:text-gray-400">
        <Folder size={20} />
      </div>
      <div className="flex flex-col">
        <select
          aria-label="Project"
          value={value}
          disabled={disabled}
          onChange={(event) => void handleChange(event.target.value)}
          className="bg-transparent border-none focus:ring-0 text-gray-900 dark:text-white"
        >
          <option value="">No project</option>
          {projects.map((project) => (
            <option key={project.id} value={project.id}>
              {project.name}
            </option>
          ))}
          <option value={NEW_PROJECT}>+ New project…</option>
        </select>
        {error && <span className="text-xs text-red-600">{error}</span>}
      </div>
    </div>
  );
};
