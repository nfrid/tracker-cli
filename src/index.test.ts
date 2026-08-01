import { describe, expect, test } from "bun:test";
import * as api from "./index.ts";
import {
	addComment,
	buildAddCommentRequest,
	buildCreateRequest,
	buildDeleteCommentRequest,
	buildEditCommentRequest,
	buildListCommentsRequest,
	buildSearchRequest,
	buildTransitionRequest,
	buildUpdateRequest,
	countIssues,
	createIssue,
	deleteComment,
	editComment,
	formatJson,
	formatPretty,
	formatTable,
	listComments,
	listTransitions,
	resolveOutputFormat,
	searchIssues,
	setIssueStatus,
	updateIssue,
} from "./index.ts";

const establishedFunctionExports = [
	"downloadIssueAttachments",
	"formatIssue",
	"getIssue",
	"getTrackerConfig",
	"loadTrackerEnv",
] as const;

const establishedClassExports = ["TrackerApiError", "TrackerClient"] as const;

describe("public API", () => {
	test("keeps established function exports available", () => {
		const exports = {
			downloadIssueAttachments: api.downloadIssueAttachments,
			formatIssue: api.formatIssue,
			getIssue: api.getIssue,
			getTrackerConfig: api.getTrackerConfig,
			loadTrackerEnv: api.loadTrackerEnv,
		};
		for (const name of establishedFunctionExports)
			expect(typeof exports[name]).toBe("function");
	});

	test("keeps established class exports available", () => {
		const exports = {
			TrackerApiError: api.TrackerApiError,
			TrackerClient: api.TrackerClient,
		};
		for (const name of establishedClassExports)
			expect(typeof exports[name]).toBe("function");
	});

	test("exports the human output formatters", () => {
		expect(typeof formatJson).toBe("function");
		expect(typeof formatPretty).toBe("function");
		expect(typeof formatTable).toBe("function");
		expect(typeof resolveOutputFormat).toBe("function");
	});

	test("exports the Phase 4 search functions", () => {
		expect(typeof buildSearchRequest).toBe("function");
		expect(typeof searchIssues).toBe("function");
		expect(typeof countIssues).toBe("function");
	});

	test("exports the Phase 5 create functions", () => {
		expect(typeof buildCreateRequest).toBe("function");
		expect(typeof createIssue).toBe("function");
	});

	test("exports the Phase 6 update functions", () => {
		expect(typeof buildUpdateRequest).toBe("function");
		expect(typeof updateIssue).toBe("function");
	});

	test("exports the Phase 7 workflow functions", () => {
		expect(typeof buildTransitionRequest).toBe("function");
		expect(typeof listTransitions).toBe("function");
		expect(typeof setIssueStatus).toBe("function");
	});

	test("exports the Phase 11 attachment resource", () => {
		expect(typeof api.createAttachmentsClient).toBe("function");
		expect(typeof api.TrackerAttachmentsClient).toBe("function");
		expect(typeof api.buildListAttachmentsRequest).toBe("function");
		expect(typeof api.buildUploadAttachmentRequest).toBe("function");
		expect(typeof api.buildUploadTemporaryAttachmentRequest).toBe("function");
		expect(typeof api.listAttachments).toBe("function");
		expect(typeof api.uploadAttachment).toBe("function");
		expect(typeof api.uploadTemporaryAttachment).toBe("function");
		expect(typeof api.downloadAttachment).toBe("function");
		expect(typeof api.deleteAttachment).toBe("function");
	});

	test("exports the Phase 14 checklist resource", () => {
		expect(typeof api.createChecklistClient).toBe("function");
		expect(typeof api.TrackerChecklistClient).toBe("function");
		expect(typeof api.buildListChecklistItemsRequest).toBe("function");
		expect(typeof api.buildAddChecklistItemRequest).toBe("function");
		expect(typeof api.buildEditChecklistItemRequest).toBe("function");
		expect(typeof api.buildEditChecklistPlan).toBe("function");
		expect(typeof api.buildDeleteChecklistItemRequest).toBe("function");
		expect(typeof api.buildClearChecklistRequest).toBe("function");
		expect(typeof api.listChecklistItems).toBe("function");
		expect(typeof api.addChecklistItem).toBe("function");
		expect(typeof api.editChecklistItem).toBe("function");
		expect(typeof api.deleteChecklistItem).toBe("function");
		expect(typeof api.clearChecklist).toBe("function");
		expect(typeof api.createChecklistClient).toBe("function");
		expect(typeof api.TrackerChecklistClient).toBe("function");
		expect(typeof api.normalizeChecklistDate).toBe("function");
		expect(typeof api.normalizeChecklistLimit).toBe("function");
		expect(typeof api.normalizeChecklistText).toBe("function");
	});

	test("exports the Phase 15 sprints resource", () => {
		expect(typeof api.createSprintClient).toBe("function");
		expect(typeof api.TrackerSprintClient).toBe("function");
		expect(typeof api.buildListBoardSprintsRequest).toBe("function");
		expect(typeof api.buildGetSprintRequest).toBe("function");
		expect(typeof api.buildReplaceIssueSprintsRequest).toBe("function");
		expect(typeof api.buildClearIssueSprintsRequest).toBe("function");
		expect(typeof api.listBoardSprints).toBe("function");
		expect(typeof api.getSprint).toBe("function");
		expect(typeof api.replaceIssueSprints).toBe("function");
		expect(typeof api.clearIssueSprints).toBe("function");
		expect(typeof api.createSprintClient).toBe("function");
		expect(typeof api.TrackerSprintClient).toBe("function");
	});

	test("exports the Phase 13 issue links resource", () => {
		expect(typeof api.createIssueLinksClient).toBe("function");
		expect(typeof api.TrackerIssueLinksClient).toBe("function");
		expect(typeof api.buildListIssueLinksRequest).toBe("function");
		expect(typeof api.buildAddIssueLinkRequest).toBe("function");
		expect(typeof api.buildDeleteIssueLinkRequest).toBe("function");
		expect(typeof api.listIssueLinks).toBe("function");
		expect(typeof api.addIssueLink).toBe("function");
		expect(typeof api.deleteIssueLink).toBe("function");
	});

	test("exports the Phase 12 worklog resource", () => {
		expect(typeof api.createWorklogsClient).toBe("function");
		expect(typeof api.TrackerWorklogsClient).toBe("function");
		expect(typeof api.buildListWorklogsRequest).toBe("function");
		expect(typeof api.buildSearchWorklogsRequest).toBe("function");
		expect(typeof api.buildAddWorklogRequest).toBe("function");
		expect(typeof api.buildEditWorklogRequest).toBe("function");
		expect(typeof api.buildDeleteWorklogRequest).toBe("function");
		expect(typeof api.listWorklogs).toBe("function");
		expect(typeof api.searchWorklogs).toBe("function");
		expect(typeof api.addWorklog).toBe("function");
		expect(typeof api.editWorklog).toBe("function");
		expect(typeof api.deleteWorklog).toBe("function");
	});

	test("exports the Phase 10 comment resource", () => {
		expect(typeof api.createCommentsClient).toBe("function");
		expect(typeof api.TrackerCommentsClient).toBe("function");
		expect(typeof buildListCommentsRequest).toBe("function");
		expect(typeof buildAddCommentRequest).toBe("function");
		expect(typeof buildEditCommentRequest).toBe("function");
		expect(typeof buildDeleteCommentRequest).toBe("function");
		expect(typeof listComments).toBe("function");
		expect(typeof addComment).toBe("function");
		expect(typeof editComment).toBe("function");
		expect(typeof deleteComment).toBe("function");
	});

	test("preserves the mg compatibility fixture signatures and resource surface", () => {
		const get: typeof api.getIssue = api.getIssue;
		const load: typeof api.loadTrackerEnv = api.loadTrackerEnv;
		const error = new api.TrackerApiError("failure", 422, "body", {
			code: "HTTP_ERROR",
		});
		expect(typeof get).toBe("function");
		expect(typeof load).toBe("function");
		expect(error.status).toBe(422);
		expect(error.responseBody).toBe("body");
		expect(error.code).toBe("HTTP_ERROR");
		const operations = [
			api.listComments,
			api.addComment,
			api.editComment,
			api.deleteComment,
			api.listAttachments,
			api.uploadAttachment,
			api.uploadTemporaryAttachment,
			api.downloadAttachment,
			api.deleteAttachment,
			api.listChecklistItems,
			api.addChecklistItem,
			api.editChecklistItem,
			api.deleteChecklistItem,
			api.clearChecklist,
			api.listBoardSprints,
			api.getSprint,
			api.replaceIssueSprints,
			api.clearIssueSprints,
			api.listIssueLinks,
			api.addIssueLink,
			api.deleteIssueLink,
			api.listWorklogs,
			api.searchWorklogs,
			api.addWorklog,
			api.editWorklog,
			api.deleteWorklog,
		] as const;
		expect(
			operations.every((operation) => typeof operation === "function"),
		).toBe(true);
	});

	test("exports the Phase 9 transport foundation", () => {
		expect(typeof api.buildTrackerUrl).toBe("function");
		expect(typeof api.normalizeOpaqueIdentifier).toBe("function");
		expect(typeof api.encodeOpaqueIdentifier).toBe("function");
		expect(typeof api.paginateCursor).toBe("function");
		expect(typeof api.paginateLinks).toBe("function");
		expect(typeof api.parseNextLink).toBe("function");
		expect(typeof api.registerResourceCommand).toBe("function");
	});
});
