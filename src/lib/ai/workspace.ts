/**
 * AI workspace helpers.
 *
 * `X-Workspace-Id` is only valid for a UUID provisioned inside the AI service.
 * Local BNOS organization IDs must be mapped to such a UUID first (see the
 * bdgo-ai-service integration guide); otherwise the request is rejected.
 */

const WORKSPACE_ID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isValidWorkspaceId(value: string | null | undefined): boolean {
	return typeof value === 'string' && WORKSPACE_ID_REGEX.test(value.trim());
}

export interface BdgoWorkspace {
	workspaceId: string;
	name?: string;
	appId?: string;
	role?: string;
	monthlyCreditLimit?: string | null;
}

export interface AiWorkspaceMapEntry {
	workspaceId: string;
	workspaceName: string;
	updatedAt: number;
}

const WORKSPACE_MAP_KEY = 'bnos-os:ai-workspace-map';

type WorkspaceMapRecord = Record<string, AiWorkspaceMapEntry>;

function mapStorage(): Storage | null {
	if (typeof localStorage === 'undefined') return null;
	try {
		return localStorage;
	} catch {
		return null;
	}
}

function readAll(): WorkspaceMapRecord {
	const storage = mapStorage();
	if (!storage) return {};
	try {
		const raw = storage.getItem(WORKSPACE_MAP_KEY);
		if (!raw) return {};
		const parsed = JSON.parse(raw) as Record<string, Partial<AiWorkspaceMapEntry>>;
		if (!parsed || typeof parsed !== 'object') return {};
		const out: WorkspaceMapRecord = {};
		for (const [orgId, entry] of Object.entries(parsed)) {
			if (!isValidWorkspaceId(entry?.workspaceId)) continue;
			out[orgId] = {
				workspaceId: String(entry.workspaceId),
				workspaceName:
					typeof entry.workspaceName === 'string' && entry.workspaceName.trim()
						? entry.workspaceName
						: String(entry.workspaceId),
				updatedAt: typeof entry.updatedAt === 'number' ? entry.updatedAt : 0
			};
		}
		return out;
	} catch {
		return {};
	}
}

function writeAll(record: WorkspaceMapRecord) {
	const storage = mapStorage();
	if (!storage) return;
	try {
		if (Object.keys(record).length === 0) storage.removeItem(WORKSPACE_MAP_KEY);
		else storage.setItem(WORKSPACE_MAP_KEY, JSON.stringify(record));
	} catch {
		/* storage unavailable */
	}
}

/** Non-secret mapping of a local organization id → AI-service workspace UUID. */
export function readWorkspaceMap(orgId: string | null | undefined): AiWorkspaceMapEntry | null {
	if (!orgId) return null;
	return readAll()[orgId] ?? null;
}

export function writeWorkspaceMap(
	orgId: string | null | undefined,
	value: Omit<AiWorkspaceMapEntry, 'updatedAt'> & { updatedAt?: number }
) {
	if (!orgId || !isValidWorkspaceId(value.workspaceId)) return;
	const record = readAll();
	record[orgId] = {
		workspaceId: value.workspaceId,
		workspaceName: value.workspaceName?.trim() || value.workspaceId,
		updatedAt: value.updatedAt ?? Date.now()
	};
	writeAll(record);
}

export function clearWorkspaceMap(orgId: string | null | undefined) {
	if (!orgId) return;
	const record = readAll();
	if (!(orgId in record)) return;
	delete record[orgId];
	writeAll(record);
}
