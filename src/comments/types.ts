import type { TrackerConfig } from "../config.ts";
import type {
	TrackerHeaders,
	TrackerQuery,
	TrackerRequestOptions,
} from "../tracker/request.ts";
import type { JsonObject } from "../tracker/schemas.ts";
import type { Comment } from "./schemas.ts";

export const COMMENT_EXPANDS = ["attachments", "html", "all"] as const;
export type CommentExpand = (typeof COMMENT_EXPANDS)[number];

export const DEFAULT_COMMENTS_PAGE_SIZE = 50;
export const DEFAULT_COMMENTS_LIMIT = 50;
export const MAX_COMMENTS_LIMIT = 1_000;
export const DEFAULT_COMMENTS_SAFETY_CAP = 100;

export type CommentBodyInput = {
	text: string;
	attachmentIds?: readonly string[];
	markupType?: string;
};

export type AddCommentInput = CommentBodyInput & {
	notifyFollowers?: boolean;
};
export type EditCommentInput = CommentBodyInput;
/** Shared body spelling for callers that do not distinguish add/edit. */
export type CommentInput = CommentBodyInput;

export type BuiltListCommentsRequest = {
	method: "GET";
	path: `/issues/${string}/comments`;
	query: {
		expand?: CommentExpand;
		perPage: number;
		id?: string;
	};
};
export type BuiltAddCommentRequest = {
	method: "POST";
	path: `/issues/${string}/comments`;
	query?: { isAddToFollowers?: boolean };
	body: JsonObject;
};
export type BuiltEditCommentRequest = {
	method: "PATCH";
	path: `/issues/${string}/comments/${string}`;
	body: JsonObject;
};
export type BuiltDeleteCommentRequest = {
	method: "DELETE";
	path: `/issues/${string}/comments/${string}`;
};

/** A small adapter around the shared request primitive, easy to mock in tests. */
export type CommentsRequestClient = {
	request<T>(
		path: string,
		options: TrackerRequestOptions<T>,
	): Promise<T | undefined | Response>;
	/** Optional base URL used to validate relative pagination links. */
	baseUrl?: string;
};
/** Short public alias for the injected comments adapter. */
export type CommentsClient = CommentsRequestClient;

export type CommentRequestControls = Pick<
	TrackerRequestOptions,
	"headers" | "timeoutMs" | "signal" | "maxRetries" | "maxRetryDelayMs"
>;

export type CommentsServiceOptions = CommentRequestControls & {
	config?: TrackerConfig;
	client?: CommentsRequestClient;
	/** Optional grouped request controls retained for consistency with other resources. */
	request?: CommentRequestControls;
	controls?: CommentRequestControls;
	/** Base URL for an injected client that does not expose one itself. */
	baseUrl?: string;
};

export type ListCommentsOptions = CommentsServiceOptions & {
	limit?: number;
	perPage?: number;
	/** Alias for perPage useful to callers using the shared pagination vocabulary. */
	pageSize?: number;
	safetyCap?: number;
	expand?: CommentExpand;
	id?: string;
};

export type AddCommentRequestOptions = {
	notifyFollowers?: boolean;
};
export type AddCommentOptions = CommentsServiceOptions;
export type EditCommentOptions = CommentsServiceOptions;
export type DeleteCommentOptions = CommentsServiceOptions;

export type CommentQuery = TrackerQuery;
export type CommentResponse = Comment;
export type CommentHeaders = TrackerHeaders;
