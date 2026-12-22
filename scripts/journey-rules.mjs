import {journeyTextRules} from '../src/journey-html.ts';
import {journeyHeaderRules} from '../src/journey-transport.ts';

export const swiftJourneyPath=new URL('../mac/Sources/HarnessMac/GuideJourneyText.swift',import.meta.url);

// Only the expression data is generated. The native projection uses Foundation
// and has no JS runtime, page script, app configuration or network dependency.
export function swiftJourneyRules(){
  const literal=value=>{
    if(/["#\r\n]/.test(value))throw Error('Review the native journey expression delimiter.');
    return '#"'+value+'"#';
  };
  return [
    '// Generated from src/journey-html.ts and src/journey-transport.ts by npm run bundle.',
    'enum GuideJourneyText {',
    '    static let blocked = '+literal('(?i)'+journeyTextRules.blocked),
    '    static let notices = '+literal(journeyTextRules.notices),
    '    static let blockedHeaders:Set<String> = ['+journeyHeaderRules.forbidden.map(literal).join(',')+']',
    '    static let sessionHeader = '+literal(journeyHeaderRules.session),
    '}',''
  ].join('\n');
}
