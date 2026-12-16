import React, { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { BatchResult, type UploadBatch } from './BatchResult';

export const BatchView: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const [batch, setBatch] = useState<UploadBatch | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!id) return;
    void fetch(`/api/batches/${encodeURIComponent(id)}`)
      .then(async (response) => {
        if (!response.ok) {
          throw new Error(response.status === 404 ? 'Batch not found.' : 'Failed to load batch.');
        }
        setBatch((await response.json()) as UploadBatch);
      })
      .catch((loadError: unknown) => setError(loadError instanceof Error ? loadError.message : 'Failed to load batch.'));
  }, [id]);

  if (error) {
    return <div className="text-red-600 dark:text-red-400">{error}</div>;
  }

  if (!batch) {
    return (
      <div className="flex justify-center items-center py-20">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600"></div>
      </div>
    );
  }

  return <BatchResult batch={batch} />;
};
