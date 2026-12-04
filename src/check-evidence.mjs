import { executionFacts } from './evidence-facts.mjs';
import { detectEnvironmentFailure } from './environment-failure.mjs';
export { evidenceKind } from './evidence-facts.mjs';

export function fullTimeoutDiagnosis(job, receipt, facts) {
  if (job.check.stage === "full" && facts.timeoutMentions > 1 && receipt?.id === job.id &&
      !receipt.signal && !receipt.launchError && !receipt.timedOut && !facts.environmentFailure && !receipt.environmentFailure)
    return { classification: "test-case-timeouts", timeoutMentions: facts.timeoutMentions,
      reason: `保留的 full 日志中有 ${facts.timeoutMentions} 处用例或钩子超时记录。请核对用例、机器负载和共享资源后重跑。` };
}

export function checkEvidenceFacts(check, receipt, output) {
  const facts = executionFacts(check,output), kind = facts.evidenceKind;
  const noStartupFailure = !receipt.launchError && !receipt.signal && !receipt.timedOut;
  const correction = receipt.environmentFailureReason === 'failed-before-tests' && noStartupFailure &&
    (kind === 'test' && facts.emptyTests || kind === 'probe' && facts.errorStackSeen &&
      !detectEnvironmentFailure(receipt,output,receipt.startedAt,check).environmentFailure)
    ? { environmentFailure:false,environmentFailureReason:null,matchedRule:null,reason:null,
      ...(receipt.classification==='environment-failed'&&{classification:null}) } : {};
  const base = { ...facts, ...correction, argv: [...check.argv] };
  if (kind !== 'test') return { ...base,
    caseReadback: 'not-applicable', evidenceReason: '该命令以目标 argv 与退出码证明执行，不解析测试用例' };
  const caseSeen = facts.testCaseSeen;
  const timeoutMentions = caseSeen && check.stage === "full" && receipt.truncated && receipt.exitCode > 0
    ? (output.match(/\b(?:Test|Hook) timed out in\s+[\d,]+\s*ms\b/gi) ?? []).length : 0;
  return { ...base, caseReadback: caseSeen ? 'observed' : 'missing',
    ...(timeoutMentions > 1 && { timeoutMentions }),
    evidenceReason: caseSeen ? null : facts.emptyTests ? 'no --grep match / zero tests：未执行匹配的测试用例' :
      'parser missed：输出未提供可核对的测试用例执行证据，请检查 reporter 和原日志' };
}
