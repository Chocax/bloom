import { execFile } from "node:child_process";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

const owner = "little-systems";
const repository = `${owner}/bloom`;
const projectNumber = 1;
const issueFields = `
	id
	isArchived
	priority: fieldValueByName(name: "Priority") {
		... on ProjectV2ItemFieldSingleSelectValue { optionId }
	}
	content {
		... on Issue {
			number
			state
			repository { nameWithOwner }
			labels(first: 100) { nodes { name } }
		}
	}
`;
const listQuery = `
	query Inbox($owner: String!, $project: Int!, $cursor: String) {
		organization(login: $owner) {
			projectV2(number: $project) {
				id
				field(name: "Priority") {
					... on ProjectV2SingleSelectField { id options { id name } }
				}
				items(first: 50, after: $cursor, query: "is:open is:issue no:priority") {
					pageInfo { hasNextPage endCursor }
					nodes { ${issueFields} }
				}
			}
		}
	}
`;
const refreshQuery = `
	query CurrentIssue($item: ID!) {
		node(id: $item) {
			... on ProjectV2Item { ${issueFields} }
		}
	}
`;
const updateQuery = `
	mutation SetPriority($project: ID!, $item: ID!, $field: ID!, $option: String!) {
		updateProjectV2ItemFieldValue(input: {
			projectId: $project
			itemId: $item
			fieldId: $field
			value: { singleSelectOptionId: $option }
		}) { projectV2Item { id } }
	}
`;

export function priorityFor(item) {
	const issue = item?.content;
	if (
		!issue ||
		issue.repository?.nameWithOwner !== repository ||
		issue.state !== "OPEN" ||
		item.isArchived ||
		item.priority
	) {
		return null;
	}

	const labels = new Set(issue.labels.nodes.map(({ name }) => name));
	if (labels.has("priority/high")) return "High";
	if (labels.has("bug")) return "Medium";
	if (labels.has("enhancement") || labels.has("feat")) return "Low";
	return null;
}

export async function fillPriorities(request, { dryRun }) {
	const candidates = [];
	let cursor = null;
	let project;
	let options;
	do {
		const data = await request(listQuery, { owner, project: projectNumber, cursor });
		project = data.organization?.projectV2;
		if (!project?.field?.id) throw new Error("Bloom's Priority field could not be read.");
		options = new Map(project.field.options.map(({ name, id }) => [name, id]));
		if (["High", "Medium", "Low"].some((name) => !options.has(name))) {
			throw new Error("Bloom's Priority field is missing High, Medium or Low.");
		}

		// Snapshot all candidate pages before writes, since writes remove items from the filter.
		candidates.push(...project.items.nodes.filter(priorityFor));
		const page = project.items.pageInfo;
		cursor = page.hasNextPage ? page.endCursor : null;
	} while (cursor);

	const changes = [];
	for (const candidate of candidates) {
		// Re-read the item before writing so changes made during the scan take precedence.
		const current = dryRun ? candidate : (await request(refreshQuery, { item: candidate.id })).node;
		const priority = priorityFor(current);
		if (!priority) continue;

		if (!dryRun) {
			await request(updateQuery, {
				project: project.id,
				item: current.id,
				field: project.field.id,
				option: options.get(priority)
			});
		}
		changes.push({ number: current.content.number, priority });
	}
	return changes;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
	const run = promisify(execFile);
	const dryRun = process.argv.includes("--dry-run");
	const changes = await fillPriorities(async (query, variables) => {
		const fields = Object.entries(variables)
			.filter(([, value]) => value !== null)
			.flatMap(([key, value]) => [typeof value === "number" ? "-F" : "-f", `${key}=${value}`]);
		const { stdout } = await run("gh", ["api", "graphql", "-f", `query=${query}`, ...fields]);
		return JSON.parse(stdout).data;
	}, { dryRun });
	for (const { number, priority } of changes) {
		console.log(`#${number}: ${priority}`);
	}
	console.log(`${dryRun ? "Would update" : "Updated"} ${changes.length} issue(s).`);
}
