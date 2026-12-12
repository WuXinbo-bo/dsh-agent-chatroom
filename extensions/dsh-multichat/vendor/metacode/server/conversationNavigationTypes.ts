/** Read-only navigation protocol. IDs, never model text, identify a destination. */
export type QuestionAnchor = { id: string; position: string; ordinal: number; text: string; createdAt: string; recipients?: string[]; private?: boolean };
export type QuestionIndex = { conversationEpoch: number; total: number; matched: number; offset: number; limit: number; questions: QuestionAnchor[]; marks: QuestionAnchor[]; hasMore: boolean };
export type ReadingPage<T> = { conversationEpoch: number; items: T[]; positions: Record<string, string>; before?: string; after?: string; hasBefore: boolean; hasAfter: boolean };
export type NavigationRow<T> = { id: string; position: string; item: T };
