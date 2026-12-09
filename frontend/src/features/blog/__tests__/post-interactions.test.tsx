import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PostInteractions } from "../post-interactions";
import { deletePublishedComment, deletePublishedPost } from "../public-deletion-actions";
import type { PostComment, PostDetail } from "../detail-types";

const { auth, router } = vi.hoisted(() => ({
  auth: {
    user: null as null | { id: string },
    isLoading: false,
    redirectToLogin: vi.fn(),
  },
  router: { replace: vi.fn(), refresh: vi.fn() },
}));
vi.mock("../public-deletion-actions", () => ({ deletePublishedPost: vi.fn(), deletePublishedComment: vi.fn() }));
vi.mock("@/lib/auth/auth-context", () => ({ useAuth: () => auth }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

const date = "2026-02-05T14:00:00.000Z";
const oldComment: PostComment = {
  id: "old",
  body: "A previous reply.",
  author: { name: "Deleted user" },
  createdAt: date,
  updatedAt: date,
};
const initial: PostDetail = {
  id: "entry",
  title: "Museum visit",
  excerpt: "",
  body: "I visited the museum.",
  tags: [],
  images: [],
  likeCount: 2,
  commentCount: 1,
  author: { id: "owner", name: "Author" },
  createdAt: date,
  updatedAt: date,
  comments: [oldComment],
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function show() {
  return render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <PostInteractions post={initial} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  auth.user = null;
  vi.clearAllMocks();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("sends guest interactions to sign-in without changing content", async () => {
  const fetchMock = vi.fn(async () => json(initial));
  vi.stubGlobal("fetch", fetchMock);
  show();
  fireEvent.click(screen.getByRole("button", { name: "Like post" }));
  fireEvent.click(screen.getByRole("button", { name: "Sign in to comment" }));
  fireEvent.click(screen.getByRole("button", { name: "Report this post" }));
  await waitFor(() => expect(auth.redirectToLogin).toHaveBeenCalledTimes(3));
  expect(fetchMock.mock.calls).toHaveLength(1);
  expect(screen.queryByRole("button", { name: "Delete comment" })).toBeNull();
  expect(screen.queryByRole("link", { name: "Deleted user" })).toBeNull();
});

it("recovers from duplicate likes and an already-removed like using backend counts", async () => {
  auth.user = { id: "reader" };
  let count = 2;
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/posts/entry")
      return json({ ...initial, likeCount: count });
    if (url === "/api/posts/entry/like" && init?.method === "POST") {
      count = 6;
      return json(
        { error: "DUPLICATE", message: "You already like this post." },
        409,
      );
    }
    if (url === "/api/posts/entry/like" && init?.method === "DELETE") {
      count = 4;
      return json(
        { error: "NOT_FOUND", message: "You have not liked this post." },
        404,
      );
    }
    throw new Error("Unexpected request");
  });
  vi.stubGlobal("fetch", fetchMock);
  show();
  fireEvent.click(screen.getByRole("button", { name: "Like post" }));
  const unlike = await screen.findByRole("button", { name: "Unlike post" });
  expect(unlike).toHaveTextContent("6");
  fireEvent.click(unlike);
  expect(
    await screen.findByRole("button", { name: "Like post" }),
  ).toHaveTextContent("4");
  expect(
    fetchMock.mock.calls.filter(([path]) => path.endsWith("/like")),
  ).toHaveLength(2);
});

it("validates, creates, edits and confirms deletion of the reader’s own comment", async () => {
  auth.user = { id: "reader" };
  let reply: PostComment | undefined;
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/posts/entry")
      return json({
        ...initial,
        comments: reply ? [oldComment, reply] : [oldComment],
      });
    if (
      url === "/api/posts/entry/comments" ||
      (url === "/api/comments/new" && init?.method === "PATCH")
    ) {
      reply = {
        id: "new",
        author: { id: "reader", name: "Reader" },
        body: JSON.parse(String(init?.body)).body,
        createdAt: date,
        updatedAt: date,
      };
      return json(reply);
    }
    throw new Error("Unexpected request");
  });
  vi.mocked(deletePublishedComment).mockImplementation(async () => {
    reply = undefined;
    return null;
  });
  vi.stubGlobal("fetch", fetchMock);
  show();
  const field = screen.getByRole("textbox", { name: "Add a comment" });
  const submit = screen.getByRole("button", { name: "Post comment" });
  fireEvent.change(field, { target: { value: "  " } });
  fireEvent.click(submit);
  expect(await screen.findByText("Write a comment first.")).toBeInTheDocument();
  fireEvent.change(field, { target: { value: "a".repeat(501) } });
  fireEvent.click(submit);
  expect(
    await screen.findByText("Use 500 characters or fewer."),
  ).toBeInTheDocument();
  expect(
    fetchMock.mock.calls.some(([path]) => path.endsWith("/comments")),
  ).toBe(false);
  fireEvent.change(field, { target: { value: "  First draft  " } });
  fireEvent.click(submit);
  expect(await screen.findByText("First draft")).toBeInTheDocument();
  expect(fetchMock).toHaveBeenCalledWith(
    "/api/posts/entry/comments",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ body: "First draft" }),
    }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Edit comment" }));
  fireEvent.change(screen.getByLabelText("Edit your comment"), {
    target: { value: "Corrected reply" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
  expect(await screen.findByText("Corrected reply")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Delete comment" }));
  const dialog = screen.getByRole("alertdialog");
  expect(deletePublishedComment).not.toHaveBeenCalled();
  fireEvent.click(
    within(dialog).getByRole("button", { name: "Delete comment" }),
  );
  await waitFor(() => expect(deletePublishedComment).toHaveBeenCalledWith("entry", "new"));
  await waitFor(() => expect(screen.queryByText("Corrected reply")).toBeNull());
  expect(screen.getByText(oldComment.body)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Edit comment" })).toBeNull();
});

it("shows the author edit shortcut and deletes the post only after confirmation", async () => {
  auth.user = { id: "owner" };
  vi.stubGlobal("fetch", vi.fn(async () => json(initial)));
  vi.mocked(deletePublishedPost).mockResolvedValue(null);
  show();
  expect(screen.getByRole("link", { name: "Edit post" })).toHaveAttribute(
    "href",
    "/blog/entry/edit",
  );
  fireEvent.click(screen.getByRole("button", { name: "Delete post" }));
  const dialog = screen.getByRole("alertdialog");
  expect(deletePublishedPost).not.toHaveBeenCalled();
  fireEvent.click(within(dialog).getByRole("button", { name: "Delete post" }));
  await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/blog"));
  expect(deletePublishedPost).toHaveBeenCalledWith("entry");
});
