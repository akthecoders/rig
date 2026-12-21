import {digest,fail} from '../contracts.ts';
import {knowledgeParser} from './core.ts';
export {clarificationHeading,usableText,validSourceId,type KnowledgeFact,type KnowledgeSection,
  type KnowledgeIndex,type KnowledgeChanges} from './core.ts';

export const {indexKnowledge,intactIndex,audienceIndex}=knowledgeParser(digest,fail);
