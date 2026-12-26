/**
 * manual 通道适配器。
 * 职责：解析粘贴/上传的纯文本或 JSON → LabReport[]（页面不可用时的兜底通道）。
 */
import { AppError, ErrorCode } from '../../../utils/errors.js';
import { textParser } from '../parsers/textParser.js';

export const manualAdapter = {
  /**
   * 统一适配器接口。
   * @param {{rawText?:string, reportTime?:string, reportType?:string, reportNo?:string, sourceUrl?:string}} [params]
   * @returns {Array<object>} LabReport[]
   */
  async fetchLabReports(params = {}) {
    if (!params.rawText) {
      throw new AppError(
        ErrorCode.LAB_PARSE_FAILED,
        'manual 通道需要提供 rawText（粘贴的文本或 JSON）',
        422,
      );
    }
    return textParser.parse(params.rawText, {
      reportTime: params.reportTime,
      reportType: params.reportType,
      reportNo: params.reportNo,
      sourceUrl: params.sourceUrl || 'manual',
    });
  },

  /**
   * 直接解析（供 labService.saveManual 复用）。
   * @param {string|object} rawText
   * @param {object} [options]
   * @returns {Array<object>}
   */
  parse(rawText, options = {}) {
    return textParser.parse(rawText, options);
  },
};

export default manualAdapter;
