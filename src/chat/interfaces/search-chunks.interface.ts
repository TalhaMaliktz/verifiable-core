export interface CandidateChunk {
    id: string;
    documentId: string;
    documentTitle: string;
    chunkIndex: number;
    chunkType?: string | null;
    text: string;
    amc?: string | null;
    fundName?: string | null;
    fundSymbol?: string | null;
    period?: string | null;
    filename?: string | null;
    pageNumber?: number | null;
    sourceUrl?: string | null;
}

export interface FusedChunk extends CandidateChunk {
    rrfScore: number;
}