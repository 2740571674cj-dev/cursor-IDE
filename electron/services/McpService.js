import fs from 'fs';
import path from 'path';
import ShadowManager from './ShadowManager.js';

class McpService {
    constructor() {
        this.servers = ['workspace']; // Default server
    }

    listResources(serverFilter, context) {
        const workspacePath = context?.workspacePath;
        if (!workspacePath) return [];

        let resources = [];

        // Server: workspace
        if (!serverFilter || serverFilter === 'workspace') {
            resources.push({
                uri: 'workspace://open_files',
                name: 'Open Files',
                description: 'List of currently open files in the editor',
                mimeType: 'application/json',
                server: 'workspace'
            });
            resources.push({
                uri: 'workspace://pending_changes',
                name: 'Pending Changes',
                description: 'List of files with shadow changes pending review',
                mimeType: 'application/json',
                server: 'workspace'
            });
             resources.push({
                uri: 'workspace://structure',
                name: 'Project Structure',
                description: 'Root level project structure',
                mimeType: 'text/plain',
                server: 'workspace'
            });
        }
        
        // Add more servers if needed (Phase E)

        return resources;
    }

    async fetchResource(server, uri, downloadPath, context) {
        const workspacePath = context?.workspacePath;
        if (!workspacePath) throw new Error('No workspace context');
        
        // Server: workspace
        if (server === 'workspace') {
            if (uri === 'workspace://open_files') {
                const openFiles = context?.openFiles || [];
                const active = context?.activeFile || null;
                return JSON.stringify({ openFiles, active }, null, 2);
            }
            if (uri === 'workspace://pending_changes') {
                const changes = ShadowManager.getPendingChanges(workspacePath);
                return JSON.stringify(changes, null, 2);
            }
            if (uri === 'workspace://structure') {
                // simple ls
                const items = fs.readdirSync(workspacePath);
                return items.join('\n');
            }
        }
        
        throw new Error(`Unknown server or URI: ${server}/${uri}`);
    }
}

export default new McpService();
