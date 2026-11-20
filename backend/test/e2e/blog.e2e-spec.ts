import { Types } from 'mongoose';
import { Agent, Harness, createAdmin, createHarness, newAgent, registerUser } from './harness';

process.env.STRIPE_WEBHOOK_SECRET = process.env.STRIPE_WEBHOOK_SECRET ?? 'whsec_blog_e2e_only';
delete process.env.STRIPE_SECRET_KEY;

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x00]);

let harness: Harness;
let author: Agent;
let authorId: string;
let authorName: string;
let reader: Agent;

beforeAll(async () => {
  harness = await createHarness();
  const writer = await registerUser(harness, { name: 'Blog Author' });
  author = writer.agent;
  authorId = writer.id;
  authorName = 'Blog Author';
  const fan = await registerUser(harness, { name: 'Blog Reader' });
  reader = fan.agent;
});

afterAll(async () => {
  await harness.close();
});

async function createPost(
  agent: Agent,
  overrides: Partial<{ title: string; body: string; tags: string[]; status: 'draft' | 'published' }> = {},
): Promise<Record<string, unknown>> {
  const response = await agent
    .post('/api/posts')
    .send({
      title: overrides.title ?? 'A post about Kyoto',
      body: overrides.body ?? 'The temples open early.',
      tags: overrides.tags ?? ['japan', 'kyoto'],
      status: overrides.status ?? 'draft',
    })
    .expect(201);
  return response.body as Record<string, unknown>;
}

function uniqueTag(prefix = 'tag'): string {
  return `${prefix}-${new Types.ObjectId().toHexString().slice(-8)}`;
}

describe('blog posts (BLG-01..04)', () => {
  it('creates a draft that is invisible to guests and other users', async () => {
    const post = await createPost(author, { title: 'My draft' });
    expect(post).toMatchObject({
      title: 'My draft',
      status: 'draft',
      likeCount: 0,
      commentCount: 0,
      score: 0,
      author: { id: authorId, name: authorName },
    });

    const guest = newAgent(harness);
    await guest.get(`/api/posts/${post.id}`).expect(404);
    await reader.get(`/api/posts/${post.id}`).expect(404);

    const list = await guest.get('/api/posts').expect(200);
    expect(list.body.data.map((row: { id: string }) => row.id)).not.toContain(post.id);
  });

  it('publishes with a PATCH and then appears publicly with its body', async () => {
    const draft = await createPost(author, { title: 'Publish me' });
    const published = await author
      .patch(`/api/posts/${draft.id}`)
      .send({ status: 'published' })
      .expect(200);
    expect(published.body.status).toBe('published');

    const guest = newAgent(harness);
    const list = await guest.get('/api/posts?q=Publish me').expect(200);
    expect(list.body.data[0]).toMatchObject({ id: draft.id, title: 'Publish me', author: { name: authorName } });

    const detail = await guest.get(`/api/posts/${draft.id}`).expect(200);
    expect(detail.body).toMatchObject({ id: draft.id, title: 'Publish me', body: 'The temples open early.' });
    expect(detail.body.comments).toEqual([]);
  });

  it('refuses a sixth tag and a tag longer than 30 characters', async () => {
    const many = ['a', 'b', 'c', 'd', 'e', 'f'];
    const sixth = await author
      .post('/api/posts')
      .send({ title: 'Too many tags', body: 'Body', tags: many })
      .expect(400);
    expect(sixth.body.error).toBe('VALIDATION_FAILED');

    const long = await author
      .post('/api/posts')
      .send({ title: 'Long tag', body: 'Body', tags: ['x'.repeat(31)] })
      .expect(400);
    expect(long.body.error).toBe('VALIDATION_FAILED');
  });

  it('edits and deletes only the author’s own posts', async () => {
    const post = await createPost(author, { title: 'Mine to edit' });

    await reader.patch(`/api/posts/${post.id}`).send({ title: 'Hijacked' }).expect(404);
    await reader.delete(`/api/posts/${post.id}`).expect(404);

    const edited = await author.patch(`/api/posts/${post.id}`).send({ title: 'Edited' }).expect(200);
    expect(edited.body.title).toBe('Edited');

    await author.delete(`/api/posts/${post.id}`).expect(200);
    await author.get(`/api/posts/${post.id}`).expect(404);
  });

  it('lists the caller’s own posts, drafts included, and nobody else’s', async () => {
    const draft = await createPost(author, { title: 'Only mine' });

    const mine = await author.get('/api/posts/mine').expect(200);
    expect(mine.body.data.map((row: { id: string }) => row.id)).toContain(draft.id);
    expect(mine.body.meta).toMatchObject({ page: 1, limit: 10 });

    const readers = await reader.get('/api/posts/mine').expect(200);
    expect(readers.body.data.map((row: { id: string }) => row.id)).not.toContain(draft.id);
  });

  it('requires a session to create a post', async () => {
    const guest = newAgent(harness);
    const response = await guest
      .post('/api/posts')
      .send({ title: 'Nope', body: 'Nope' })
      .expect(401);
    expect(response.body.error).toBe('AUTH_REQUIRED');
  });
});

describe('draft and hidden reads (BLG-03, GEN-10)', () => {
  it('shows a draft to its author and to nobody else', async () => {
    const draft = await createPost(author, { title: 'Private draft' });

    const owner = await author.get(`/api/posts/${draft.id}`).expect(200);
    expect(owner.body).toMatchObject({ id: draft.id, status: 'draft', title: 'Private draft' });

    await reader.get(`/api/posts/${draft.id}`).expect(404);
    await newAgent(harness).get(`/api/posts/${draft.id}`).expect(404);
  });

  it('shows a hidden post and its hidden comments to the author and an admin', async () => {
    const post = await createPost(author, { title: 'Under review', status: 'published' });
    const comment = await reader
      .post(`/api/posts/${post.id}/comments`)
      .send({ body: 'Flagged by a reader' })
      .expect(201);

    await harness.connection
      .collection('posts')
      .updateOne({ _id: new Types.ObjectId(String(post.id)) }, { $set: { isHidden: true } });
    await harness.connection
      .collection('comments')
      .updateOne({ _id: new Types.ObjectId(String(comment.body.id)) }, { $set: { isHidden: true } });

    await reader.get(`/api/posts/${post.id}`).expect(404);
    await newAgent(harness).get(`/api/posts/${post.id}`).expect(404);

    const admin = await createAdmin(harness, `blog-admin-${new Types.ObjectId()}@travel.local`);
    for (const viewer of [author, admin]) {
      const detail = await viewer.get(`/api/posts/${post.id}`).expect(200);
      expect(detail.body.comments.map((row: { id: string }) => row.id)).toContain(String(comment.body.id));
    }
  });
});

describe('comments (BLG-05, BLG-07)', () => {
  let postId: string;

  beforeAll(async () => {
    const post = await createPost(author, { title: 'Comment here', status: 'published' });
    postId = String(post.id);
  });

  it('lists comments chronologically and moves the post counters', async () => {
    const first = await reader
      .post(`/api/posts/${postId}/comments`)
      .send({ body: 'First!' })
      .expect(201);
    const second = await author
      .post(`/api/posts/${postId}/comments`)
      .send({ body: 'Second.' })
      .expect(201);

    const detail = await newAgent(harness).get(`/api/posts/${postId}`).expect(200);
    expect(detail.body.comments.map((comment: { id: string }) => comment.id)).toEqual([
      first.body.id,
      second.body.id,
    ]);
    expect(detail.body).toMatchObject({ commentCount: 2, score: 2 });
  });

  it('refuses an empty body and one longer than 500 characters', async () => {
    await reader.post(`/api/posts/${postId}/comments`).send({ body: '   ' }).expect(400);
    await reader
      .post(`/api/posts/${postId}/comments`)
      .send({ body: 'x'.repeat(501) })
      .expect(400);
  });

  it('edits and deletes only the comment’s author', async () => {
    const comment = await reader
      .post(`/api/posts/${postId}/comments`)
      .send({ body: 'Mine to edit' })
      .expect(201);

    await author.patch(`/api/comments/${comment.body.id}`).send({ body: 'Hijacked' }).expect(404);

    const edited = await reader
      .patch(`/api/comments/${comment.body.id}`)
      .send({ body: 'Edited comment' })
      .expect(200);
    expect(edited.body.body).toBe('Edited comment');

    await author.delete(`/api/comments/${comment.body.id}`).expect(404);
    await reader.delete(`/api/comments/${comment.body.id}`).expect(200);

    const stored = await harness.connection
      .collection('comments')
      .findOne({ _id: new Types.ObjectId(comment.body.id) });
    expect(stored).toBeNull();
  });

  it('cannot comment on a draft', async () => {
    const draft = await createPost(author, { title: 'No comments yet' });
    await reader
      .post(`/api/posts/${draft.id}/comments`)
      .send({ body: 'Hello?' })
      .expect(404);
  });
});

describe('likes (BLG-06)', () => {
  let postId: string;

  beforeAll(async () => {
    const post = await createPost(author, { title: 'Like me', status: 'published' });
    postId = String(post.id);
  });

  it('accepts one like per user and refuses the second', async () => {
    const like = await reader.post(`/api/posts/${postId}/like`).expect(201);
    expect(like.body).toEqual({ liked: true, likeCount: 1 });

    const second = await reader.post(`/api/posts/${postId}/like`).expect(409);
    expect(second.body.error).toBe('DUPLICATE');

    const stored = await harness.connection
      .collection('posts')
      .findOne({ _id: new Types.ObjectId(postId) });
    expect(stored).toMatchObject({ likeCount: 1, score: 1 });
  });

  it('removes the like and refuses to remove one that is not there', async () => {
    const unlike = await reader.delete(`/api/posts/${postId}/like`).expect(200);
    expect(unlike.body).toEqual({ liked: false, likeCount: 0 });

    const again = await reader.delete(`/api/posts/${postId}/like`).expect(404);
    expect(again.body.error).toBe('NOT_FOUND');
  });
});

describe('search, tags and scores (BLG-02, BLG-08, BLG-09)', () => {
  it('orders by score descending and newest first as the tie-breaker', async () => {
    const tag = uniqueTag('order');
    const older = await createPost(author, { title: 'Older high', tags: [tag], status: 'published' });
    const newer = await createPost(author, { title: 'Newer high', tags: [tag], status: 'published' });
    const low = await createPost(author, { title: 'Low score', tags: [tag], status: 'published' });

    const base = new Date('2026-11-19T08:00:00.000Z');
    await harness.connection.collection('posts').updateOne(
      { _id: new Types.ObjectId(String(older.id)) },
      { $set: { score: 5, createdAt: base } },
    );
    await harness.connection.collection('posts').updateOne(
      { _id: new Types.ObjectId(String(newer.id)) },
      { $set: { score: 5, createdAt: new Date(base.getTime() + 60_000) } },
    );
    await harness.connection.collection('posts').updateOne(
      { _id: new Types.ObjectId(String(low.id)) },
      { $set: { score: 1, createdAt: new Date(base.getTime() + 120_000) } },
    );

    const response = await newAgent(harness).get(`/api/posts?tag=${tag}`).expect(200);
    expect(response.body.data.map((row: { id: string }) => row.id)).toEqual([
      newer.id,
      older.id,
      low.id,
    ]);
    expect(response.body.meta).toMatchObject({ total: 3, limit: 10 });
  });

  it('matches the keyword in the title, the tags and the author name', async () => {
    const tag = uniqueTag('search');
    const post = await createPost(author, {
      title: 'Kyoto in the rain',
      tags: [tag],
      status: 'published',
    });

    const guest = newAgent(harness);
    const byTitle = await guest.get('/api/posts?q=rain&tag=' + tag).expect(200);
    expect(byTitle.body.data.map((row: { id: string }) => row.id)).toEqual([post.id]);

    const byTag = await guest.get(`/api/posts?q=${encodeURIComponent(tag)}`).expect(200);
    expect(byTag.body.data.map((row: { id: string }) => row.id)).toEqual([post.id]);

    const byAuthor = await guest.get(`/api/posts?q=${encodeURIComponent(authorName)}&tag=${tag}`).expect(200);
    expect(byAuthor.body.data.map((row: { id: string }) => row.id)).toEqual([post.id]);

    const none = await guest.get('/api/posts?q=zzz-nothing-matches').expect(200);
    expect(none.body.data).toEqual([]);
    expect(none.body.meta.total).toBe(0);
  });

  it('lists tags and the posts carrying one tag', async () => {
    const tag = uniqueTag('list');
    const post = await createPost(author, { title: 'Tagged', tags: [tag], status: 'published' });

    const tags = await newAgent(harness).get('/api/tags').expect(200);
    expect(tags.body.data).toEqual(
      expect.arrayContaining([{ tag, postCount: 1 }]),
    );

    const posts = await newAgent(harness).get(`/api/tags/${tag}/posts`).expect(200);
    expect(posts.body.data.map((row: { id: string }) => row.id)).toEqual([post.id]);
  });

  it('keeps the page size at 10', async () => {
    const tag = uniqueTag('page');
    for (let index = 0; index < 11; index += 1) {
      await createPost(author, { title: `Paged ${index}`, tags: [tag], status: 'published' });
    }

    const first = await newAgent(harness).get(`/api/posts?tag=${tag}`).expect(200);
    expect(first.body.data).toHaveLength(10);
    expect(first.body.meta).toMatchObject({ page: 1, limit: 10, total: 11, totalPages: 2 });

    const second = await newAgent(harness).get(`/api/posts?tag=${tag}&page=2`).expect(200);
    expect(second.body.data).toHaveLength(1);
  });
});

describe('author page and deactivation (BLG-12, ACC-12)', () => {
  it('shows the author’s name, join date and published posts', async () => {
    const page = await newAgent(harness).get(`/api/authors/${authorId}`).expect(200);
    expect(page.body).toMatchObject({
      id: authorId,
      name: authorName,
      publicItineraries: { data: [], meta: { total: 0 } },
    });
    expect(page.body.joinedAt).toEqual(expect.any(String));
    expect(page.body.posts.data.every((row: { status: string }) => row.status === 'published')).toBe(true);
  });

  it('answers NOT_FOUND for an unknown author', async () => {
    const response = await newAgent(harness).get(`/api/authors/${new Types.ObjectId()}`).expect(404);
    expect(response.body.error).toBe('NOT_FOUND');
  });

  it('hides a deactivated author’s posts from lists and detail', async () => {
    const ghost = await registerUser(harness, { name: 'Ghost Writer' });
    const post = await createPost(ghost.agent, { title: 'Vanishing', status: 'published' });

    await harness.connection
      .collection('users')
      .updateOne({ _id: new Types.ObjectId(ghost.id) }, { $set: { status: 'deactivated' } });

    const guest = newAgent(harness);
    const list = await guest.get('/api/posts?q=Vanishing').expect(200);
    expect(list.body.data).toEqual([]);

    await guest.get(`/api/posts/${post.id}`).expect(404);
  });

  it('renders a deactivated commenter as Deleted user', async () => {
    const post = await createPost(author, { title: 'Comments survive', status: 'published' });
    const commenter = await registerUser(harness, { name: 'Soon Gone' });
    await commenter.agent.post(`/api/posts/${post.id}/comments`).send({ body: 'Still here' }).expect(201);

    await harness.connection
      .collection('users')
      .updateOne({ _id: new Types.ObjectId(commenter.id) }, { $set: { status: 'deactivated' } });

    const detail = await newAgent(harness).get(`/api/posts/${post.id}`).expect(200);
    expect(detail.body.comments[0]).toMatchObject({ body: 'Still here', author: { name: 'Deleted user' } });
    expect(detail.body.comments[0].author).not.toHaveProperty('id');
  });
});

describe('public itineraries on the author page (BLG-12)', () => {
  it('lists only public, visible itineraries, newest first, ten per page', async () => {
    const base = Date.parse('2026-11-20T08:00:00.000Z');
    const rows = Array.from({ length: 15 }, (_, index) => ({
      _id: new Types.ObjectId(),
      userId: index === 14 ? new Types.ObjectId() : new Types.ObjectId(authorId),
      title: `Trip ${index}`,
      countries: ['JP'],
      startDate: '2026-12-01',
      visibility: index === 13 ? 'private' : 'public',
      isHidden: index === 12,
      createdAt: new Date(base + index * 60_000),
      updatedAt: new Date(base + index * 60_000),
    }));
    await harness.connection.collection('itineraries').insertMany(rows);

    const first = await newAgent(harness).get(`/api/authors/${authorId}`).expect(200);
    expect(first.body.publicItineraries.meta).toMatchObject({
      page: 1,
      limit: 10,
      total: 12,
      totalPages: 2,
    });
    expect(first.body.publicItineraries.data.map((row: { title: string }) => row.title)).toEqual([
      ...Array.from({ length: 10 }, (_, index) => `Trip ${11 - index}`),
    ]);
    expect(first.body.publicItineraries.data[0]).toMatchObject({
      id: String(rows[11]._id),
      title: 'Trip 11',
      countries: ['JP'],
      startDate: '2026-12-01',
    });

    const second = await newAgent(harness).get(`/api/authors/${authorId}?page=2`).expect(200);
    expect(second.body.publicItineraries.data.map((row: { title: string }) => row.title)).toEqual([
      'Trip 1',
      'Trip 0',
    ]);
  });
});

describe('post images (BLG-10, GEN-08)', () => {
  let postId: string;

  beforeAll(async () => {
    const post = await createPost(author, { title: 'Pictures', status: 'published' });
    postId = String(post.id);
  });

  it('stores a JPEG/PNG by its magic bytes and lists it on the post', async () => {
    const upload = await author
      .post(`/api/posts/${postId}/images`)
      .attach('file', PNG, { filename: 'kyoto.png', contentType: 'image/png' })
      .expect(201);

    expect(upload.body).toMatchObject({ mime: 'image/png', sizeBytes: PNG.length });
    // P2's MediaService serves an absolute /uploads URL under the post owner.
    expect(upload.body.url).toMatch(
      new RegExp(`^http://localhost:3000/uploads/post/${postId}/[^/]+\\.png$`),
    );
    expect(upload.body.images).toEqual([upload.body.url]);

    const detail = await newAgent(harness).get(`/api/posts/${postId}`).expect(200);
    expect(detail.body.images).toEqual([upload.body.url]);
  });

  it('rejects a file whose bytes are not an image', async () => {
    const response = await author
      .post(`/api/posts/${postId}/images`)
      .attach('file', Buffer.from('not an image'), { filename: 'fake.png', contentType: 'image/png' })
      .expect(400);
    expect(response.body.error).toBe('UPLOAD_REJECTED');
  });

  it('stops at five images per post', async () => {
    for (let index = 0; index < 4; index += 1) {
      await author
        .post(`/api/posts/${postId}/images`)
        .attach('file', PNG, { filename: `extra-${index}.png`, contentType: 'image/png' })
        .expect(201);
    }

    const sixth = await author
      .post(`/api/posts/${postId}/images`)
      .attach('file', PNG, { filename: 'sixth.png', contentType: 'image/png' })
      .expect(400);
    expect(sixth.body.error).toBe('UPLOAD_REJECTED');
  });

  it('removes an image by its URL', async () => {
    const detail = await newAgent(harness).get(`/api/posts/${postId}`).expect(200);
    const [first] = detail.body.images as string[];

    const removed = await author
      .delete(`/api/posts/${postId}/images/${encodeURIComponent(first)}`)
      .expect(200);
    expect(removed.body.images).toHaveLength(4);
    expect(removed.body.images).not.toContain(first);
  });

  it('refuses an image on someone else’s post', async () => {
    await reader
      .post(`/api/posts/${postId}/images`)
      .attach('file', PNG, { filename: 'not-mine.png', contentType: 'image/png' })
      .expect(404);
  });
});
