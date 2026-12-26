import { test } from "node:test";
import assert from "node:assert/strict";
import { fillPriorities, priorityFor } from "./inbox-priority.mjs";

function issue(id, labels = ["bug"]) {
	return {
		id,
		content: {
			number: Number(id),
			state: "OPEN",
			repository: { nameWithOwner: "little-systems/bloom" },
			labels: { nodes: labels.map((name) => ({ name })) }
		}
	};
}

function page(nodes, next = null) {
	return {
		organization: {
			projectV2: {
				id: "project",
				field: {
					id: "priority",
					options: ["High", "Medium", "Low"].map((name) => ({ name, id: name }))
				},
				items: { nodes, pageInfo: { hasNextPage: next !== null, endCursor: next } }
			}
		}
	};
}

test("explicit high wins, bugs are medium, and enhancements are low", () => {
	assert.equal(priorityFor(issue("1", ["bug", "priority/high"])), "High");
	assert.equal(priorityFor(issue("2")), "Medium");
	assert.equal(priorityFor(issue("3", ["enhancement"])), "Low");
	assert.equal(priorityFor(issue("4", ["feat"])), "Low");
	assert.equal(priorityFor(issue("5", ["needs-info"])), null);
});

test("ignores assigned priorities, archived rows, closed issues and other repositories", () => {
	assert.equal(priorityFor({ ...issue("1"), priority: { optionId: "High" } }), null);
	assert.equal(priorityFor({ ...issue("2"), isArchived: true }), null);
	const closed = issue("3");
	closed.content.state = "CLOSED";
	assert.equal(priorityFor(closed), null);
	const elsewhere = issue("4");
	elsewhere.content.repository.nameWithOwner = "little-systems/bloom-dots";
	assert.equal(priorityFor(elsewhere), null);
	assert.equal(priorityFor({ content: {} }), null);
});

test("reads all pages first and preserves a manual priority saved during the scan", async () => {
	const first = issue("1");
	const second = issue("2", ["enhancement"]);
	const calls = [];
	const result = await fillPriorities(async (query, vars) => {
		if (query.includes("query Inbox")) {
			calls.push(vars.cursor ?? "first");
			return vars.cursor ? page([second]) : page([first], "second");
		}
		if (query.includes("query CurrentIssue")) {
			calls.push(`read ${vars.item}`);
			return { node: vars.item === first.id ? { ...first, priority: { optionId: "High" } } : second };
		}
		assert.deepEqual(vars, { project: "project", item: "2", field: "priority", option: "Low" });
		calls.push("write 2");
	}, { dryRun: false });
	assert.deepEqual(calls, ["first", "second", "read 1", "read 2", "write 2"]);
	assert.deepEqual(result, [{ number: 2, priority: "Low" }]);
});

test("dry runs use no mutation", async () => {
	const changes = await fillPriorities(async (query) => {
		assert.match(query, /query Inbox/);
		return page([issue("5")]);
	}, { dryRun: true });
	assert.deepEqual(changes, [{ number: 5, priority: "Medium" }]);
});
