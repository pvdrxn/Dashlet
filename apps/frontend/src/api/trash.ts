import type {
  TrashItemDto,
  CreateTrashItemDto,
  RestoreTrashResultDto,
} from '@widget-master/shared';
import { request } from './request';

const BASE = import.meta.env.PROD
  ? 'http://localhost:3001/api/v1/trash'
  : '/api/v1/trash';

export async function fetchTrash(): Promise<TrashItemDto[]> {
  return request<TrashItemDto[]>(BASE);
}

export async function createTrashItem(dto: CreateTrashItemDto): Promise<TrashItemDto> {
  return request<TrashItemDto>(BASE, {
    method: 'POST',
    body: JSON.stringify(dto),
  });
}

export async function createTrashItemsBatch(
  items: CreateTrashItemDto[],
): Promise<TrashItemDto[]> {
  if (items.length === 0) return [];
  return request<TrashItemDto[]>(`${BASE}/batch`, {
    method: 'POST',
    body: JSON.stringify({ items }),
  });
}

export async function restoreTrashItem(id: string): Promise<RestoreTrashResultDto> {
  return request<RestoreTrashResultDto>(`${BASE}/${encodeURIComponent(id)}/restore`, {
    method: 'POST',
  });
}

export async function deleteTrashItemForever(id: string): Promise<void> {
  return request<void>(`${BASE}/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export async function emptyTrash(): Promise<void> {
  await request<{ count: number }>(BASE, {
    method: 'DELETE',
  });
}
