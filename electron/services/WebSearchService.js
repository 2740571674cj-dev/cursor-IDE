import fs from 'fs';
import path from 'path';

class WebSearchService {
    constructor() {
        this.cache = new Map();
    }

    async search({ query, num_results = 5 }) {
        try {
            // "No key" implementation using DuckDuckGo HTML scraping
            // Note: specific selectors might change, this is a best-effort implementation
            const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
            
            const response = await fetch(url, {
                headers: {
                    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
                }
            });

            if (!response.ok) {
                return { error: `Search failed with status ${response.status}` };
            }

            const html = await response.text();
            
            // Simple regex scraping
            const results = [];
            const resultRegex = /<h2 class="result__title">[\s\S]*?<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?<a class="result__snippet"[^>]*>([\s\S]*?)<\/a>/g;
            
            let match;
            let count = 0;
            while ((match = resultRegex.exec(html)) !== null && count < num_results) {
                // Decode HTML entities roughly
                const clean = (str) => str.replace(/<[^>]+>/g, '').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim();
                
                let link = match[1];
                // DDG redirect links
                if (link.startsWith('//duckduckgo.com/l/?uddg=')) {
                    link = decodeURIComponent(link.split('uddg=')[1].split('&')[0]);
                }

                results.push({
                    title: clean(match[2]),
                    url: link,
                    snippet: clean(match[3])
                });
                count++;
            }

            if (results.length === 0) {
                // Likely blocked (bot detection) or no results.
                return { results: [], source: 'duckduckgo-html', message: 'No results (or blocked by upstream).' };
            }

            return { results, source: 'duckduckgo-html' };

        } catch (e) {
            return { error: `Search error: ${e.message}` };
        }
    }

    async fetch({ url }) {
        try {
            const response = await fetch(url, {
                headers: {
                    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
                },
                redirect: 'follow'
            });

            if (!response.ok) {
                throw new Error(`HTTP ${response.status} ${response.statusText}`);
            }

            const contentType = response.headers.get('content-type') || '';
            if (!contentType.includes('text/html') && !contentType.includes('text/plain')) {
                throw new Error(`Unsupported content-type: ${contentType}`);
            }

            const text = await response.text();
            
            // Simple "Reader Mode" conversion to Markdown
            // 1. Extract body/article
            // 2. Convert headers, links, lists
            
            let markdown = text;
            
            // Remove scripts/styles
            markdown = markdown.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
            markdown = markdown.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '');
            
            // Extract Title
            const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(markdown);
            const title = titleMatch ? titleMatch[1].trim() : url;

            // Simplified conversion
            // Replace <br> with \n
            markdown = markdown.replace(/<br\s*\/?>/gi, '\n');
            // Headers
            markdown = markdown.replace(/<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>/gi, (match, content) => `\n# ${content.trim()}\n`);
            // Paragraphs
            markdown = markdown.replace(/<p[^>]*>([\s\S]*?)<\/p>/gi, (match, content) => `\n${content.trim()}\n`);
            // Lists
            markdown = markdown.replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (match, content) => `- ${content.trim()}\n`);
            // Links
            markdown = markdown.replace(/<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, (match, href, text) => `[${text.trim()}](${href})`);
            
            // Strip remaining tags
            markdown = markdown.replace(/<[^>]+>/g, '');
            
            // Collapse newlines
            markdown = markdown.replace(/\n{3,}/g, '\n\n');

            // Truncate
            if (markdown.length > 20000) {
                markdown = markdown.substring(0, 20000) + '\n...(truncated)';
            }

            return {
                markdown: markdown.trim(),
                title,
                url
            };

        } catch (e) {
            throw new Error(`Failed to fetch URL: ${e.message}`);
        }
    }
}

export default new WebSearchService();
