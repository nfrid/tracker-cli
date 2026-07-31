import type { TrackerConfig } from "../config.ts";
import type {
	TrackerHeaders,
	TrackerRequestOptions,
} from "../tracker/request.ts";
import type { JsonObject } from "../tracker/schemas.ts";
import type { ChecklistItem, ChecklistMutationResponse } from "./schemas.ts";

export const DEFAULT_CHECKLIST_LIMIT = 100;
export const MAX_CHECKLIST_LIMIT = 1_000;

export type ChecklistDeadlineType = "date" | "quarter";
export type ChecklistDeadline = {
	date: string;
	deadlineType: ChecklistDeadlineType;
};
export type ChecklistItemInput = {
	text: string;
	checked?: boolean;
	assignee?: string;
	deadline?: ChecklistDeadline;
};
export type EditChecklistItemInput = Partial<ChecklistItemInput>;

export type BuiltListChecklistItemsRequest = {
	method: "GET";
	path: `/issues/${string}/checklistItems`;
	query: { perPage: number };
};
export type BuiltAddChecklistItemRequest = {
	method: "POST";
	path: `/issues/${string}/checklistItems`;
	body: JsonObject;
};
export type BuiltEditChecklistItemRequest = {
	method: "PATCH";
	path: `/issues/${string}/checklistItems/${string}`;
	body: ChecklistItem[];
};
export type BuiltDeleteChecklistItemRequest = {
	method: "DELETE";
	path: `/issues/${string}/checklistItems/${string}`;
};
export type BuiltClearChecklistRequest = {
	method: "DELETE";
	path: `/issues/${string}/checklistItems`;
};

export type ChecklistEditTransform = {
	kind: "replace-checklist-item";
	targetId: string;
	changes: EditChecklistItemInput;
	preserveUnknownFields: true;
	preserveOrder: true;
	maxItems: typeof MAX_CHECKLIST_LIMIT;
};
export type ChecklistEditPlan = {
	operation: "edit";
	get: BuiltListChecklistItemsRequest;
	patch: {
		method: "PATCH";
		path: `/issues/${string}/checklistItems/${string}`;
		transform: ChecklistEditTransform;
	};
};

export type ChecklistRequestClient = {
	request<T>(
		path: string,
		options: TrackerRequestOptions<T>,
	): Promise<T | undefined | Response>;
};
export type ChecklistRequestControls = Pick<
	TrackerRequestOptions,
	"headers" | "timeoutMs" | "signal" | "maxRetries" | "maxRetryDelayMs"
>;
export type ChecklistServiceOptions = ChecklistRequestControls & {
	config?: TrackerConfig;
	client?: ChecklistRequestClient;
	request?: ChecklistRequestControls;
	controls?: ChecklistRequestControls;
};
export type ListChecklistItemsOptions = ChecklistServiceOptions & {
	limit?: number;
};
export type AddChecklistItemOptions = ChecklistServiceOptions;
export type EditChecklistItemOptions = ChecklistServiceOptions;
export type DeleteChecklistItemOptions = ChecklistServiceOptions;
export type ClearChecklistOptions = ChecklistServiceOptions;

export type ChecklistHeaders = TrackerHeaders;
export type ChecklistResponse = ChecklistMutationResponse;
