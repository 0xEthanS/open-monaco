export interface FileEntry {
    path: string;
    content: string;
}


export interface FileEntry {
	path: string;
	content: string;
}

export interface repoEntry {
	name: string;
	url: string;
	private: boolean;
	createdAt: string;
}

export interface DeployResult {
	repo: string;
	vercelProject: string;
	vercelProjectId: string;
	filesCount: number;
	paths: string[];
}

export interface AdoptResult {
	repo: string;
	vercelProject: string;
	vercelProjectId: string;
	// False when the Vercel project already had a production deployment, so
	// nothing new was built.
	deployed: boolean;
}

export interface CloneResult {
	repo: string;
	filesCount: number;
	paths: string[];
	files: FileEntry[];
}

export interface ReposResult {
	count: number;
	repos: repoEntry[];
}

export interface RouteEntry {
	path: string;
	type: string;
	dynamic: boolean
}

export interface RoutesResult {
	repo: string;
	routes: RouteEntry[];
	pageCount: number;
	apiCount: number;
}