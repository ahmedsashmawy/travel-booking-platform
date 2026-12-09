import { beforeEach, expect, it, vi } from 'vitest';
import { redirect } from 'next/navigation';
import { serverApiFetch } from '@/lib/api/server';
import { requireBlogAuthor } from '../author-session';

vi.mock('@/lib/api/server', () => ({ serverApiFetch: vi.fn() }));
vi.mock('next/navigation', () => ({
  redirect: vi.fn(() => {
    throw new Error('Redirect');
  }),
}));

beforeEach(() => vi.clearAllMocks());

it.each(['user', 'moderator', 'admin'] as const)(
  'permits authenticated %s accounts to author posts',
  async (role) => {
    const profile = { id: 'blog-author', role, mustChangePassword: false };
    vi.mocked(serverApiFetch).mockResolvedValue({ ok: true, status: 200, data: profile, error: null });
    await expect(requireBlogAuthor('/blog/new')).resolves.toEqual(profile);
    expect(redirect).not.toHaveBeenCalled();
  },
);

it.each([401, 403])('returns unauthenticated or forbidden sessions to login (%i)', async (status) => {
  vi.mocked(serverApiFetch).mockResolvedValue({ ok: false, status, data: null, error: null });
  await expect(requireBlogAuthor('/blog/mine?page=2')).rejects.toThrow('Redirect');
  expect(redirect).toHaveBeenCalledWith('/login?next=%2Fblog%2Fmine%3Fpage%3D2');
});

it('requires password changes before opening the authoring pages', async () => {
  vi.mocked(serverApiFetch).mockResolvedValue({
    ok: true,
    status: 200,
    data: { id: 'reset-account', role: 'moderator', mustChangePassword: true },
    error: null,
  });
  await expect(requireBlogAuthor('/blog/new')).rejects.toThrow('Redirect');
  expect(redirect).toHaveBeenCalledWith('/change-password');
});
