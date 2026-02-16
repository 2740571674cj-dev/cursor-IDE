import fs from 'fs';

class PdfService {
    async extractText({ absPath, maxChars = 20000 }) {
        // pdf-parse is CJS; import dynamically for Node ESM compatibility.
        const mod = await import('pdf-parse');
        const pdfParse = mod.default || mod;

        const dataBuffer = fs.readFileSync(absPath);
        const data = await pdfParse(dataBuffer);

        let text = (data?.text || '').trim();
        if (text.length > maxChars) {
            text = text.slice(0, maxChars) + '\n...(truncated)';
        }

        return {
            pages: data?.numpages ?? null,
            text,
        };
    }
}

export default new PdfService();

