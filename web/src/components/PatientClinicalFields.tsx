/**
 * 患者病情资料（主诉 / 现病史 / 既往病史 / 目前诊断 / 精神检查 / 目前用药）
 * 的统一表单与只读展示。
 *
 * 为什么集中在这里：新增患者、编辑病情资料、患者详情、病历生成页都要用到同一组字段，
 * 标签、占位提示、行高如果各写一份，迟早会漂移成两套（后端提示词变量只认一套键名）。
 */
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import Grid from '@mui/material/Grid';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import type { Patient } from '../types';

/** 六个临床字段的键，与后端 patients 表列 / 提示词变量一一对应 */
export const CLINICAL_KEYS = [
  'chiefComplaint',
  'presentIllness',
  'pastHistory',
  'currentDiagnosis',
  'mentalExam',
  'currentMedication',
] as const;

export type ClinicalKey = (typeof CLINICAL_KEYS)[number];

export type ClinicalValues = Record<ClinicalKey, string>;

interface ClinicalMeta {
  key: ClinicalKey;
  label: string;
  placeholder: string;
  /** 多行输入框的最小行数（长文本给更多空间） */
  minRows: number;
  /** 大屏下的 12 栅格宽度：短文本并排，长文本整行 */
  width: 6 | 12;
}

export const CLINICAL_META: ClinicalMeta[] = [
  {
    key: 'chiefComplaint',
    label: '主诉',
    placeholder: '如：自语自笑、疑人害己 2 年，加重 1 个月',
    minRows: 2,
    width: 6,
  },
  {
    key: 'currentDiagnosis',
    label: '目前诊断',
    placeholder: '如：精神分裂症（偏执型）',
    minRows: 2,
    width: 6,
  },
  {
    key: 'presentIllness',
    label: '现病史',
    placeholder: '起病时间与诱因、病程特点、主要症状及演变、既往治疗与疗效',
    minRows: 3,
    width: 12,
  },
  {
    key: 'pastHistory',
    label: '既往病史',
    placeholder: '既往躯体疾病与精神疾病史、药物过敏史、家族史等',
    minRows: 3,
    width: 12,
  },
  {
    key: 'mentalExam',
    label: '精神检查',
    placeholder: '意识与定向力、感知觉、思维、情感、意志行为、自知力',
    minRows: 3,
    width: 12,
  },
  {
    key: 'currentMedication',
    label: '目前用药',
    placeholder: '如：奥氮平 10mg qn；丙戊酸钠缓释片 0.5g bid',
    minRows: 2,
    width: 12,
  },
];

/** 空表单 */
export function emptyClinical(): ClinicalValues {
  return CLINICAL_KEYS.reduce((acc, key) => {
    acc[key] = '';
    return acc;
  }, {} as ClinicalValues);
}

/** 从患者对象取值（后端返回 null 时统一成空串，方便受控输入） */
export function clinicalFromPatient(patient: Partial<Patient> | null | undefined): ClinicalValues {
  const values = emptyClinical();
  if (!patient) return values;
  for (const key of CLINICAL_KEYS) {
    const raw = (patient as Record<string, unknown>)[key];
    values[key] = typeof raw === 'string' ? raw : '';
  }
  return values;
}

/**
 * 转成接口负载：六个键全部带上（含空串）。
 * 空串在新增时等同于「未填写」，在编辑时等同于「清空该字段」——两种语义都符合预期。
 */
export function clinicalPayload(values: ClinicalValues): Partial<Record<ClinicalKey, string>> {
  const payload: Partial<Record<ClinicalKey, string>> = {};
  for (const key of CLINICAL_KEYS) payload[key] = values[key].trim();
  return payload;
}

/** 是否有任意一项已填写（用于「未补充」提示） */
export function hasAnyClinical(values: ClinicalValues): boolean {
  return CLINICAL_KEYS.some((key) => values[key].trim() !== '');
}

/**
 * 与基线相比是否有改动（用于弹窗「有未保存的修改」判定）。
 * 两端都 trim 后比较：多按了几个空格不算修改，避免关弹窗时白白弹一次确认。
 */
export function clinicalChanged(values: ClinicalValues, baseline: ClinicalValues): boolean {
  return CLINICAL_KEYS.some((key) => values[key].trim() !== baseline[key].trim());
}

/** 可编辑表单（新增 / 编辑共用） */
export function ClinicalFieldsForm({
  values,
  onChange,
  disabled = false,
}: {
  values: ClinicalValues;
  onChange: (next: ClinicalValues) => void;
  disabled?: boolean;
}) {
  return (
    <Grid container spacing={2}>
      {CLINICAL_META.map((meta) => (
        <Grid item xs={12} sm={meta.width} key={meta.key}>
          <TextField
            label={meta.label}
            placeholder={meta.placeholder}
            value={values[meta.key]}
            onChange={(e) => onChange({ ...values, [meta.key]: e.target.value })}
            fullWidth
            multiline
            minRows={meta.minRows}
            size="small"
            disabled={disabled}
            inputProps={{ maxLength: 2000 }}
          />
        </Grid>
      ))}
    </Grid>
  );
}

/** 只读展示：两列布局，未填写显示浅灰占位，长文本保留换行 */export function ClinicalSummary({ patient }: { patient: Partial<Patient> | null | undefined }) {
  const values = clinicalFromPatient(patient);
  return (
    <Grid container spacing={2}>
      {CLINICAL_META.map((meta) => {
        const text = values[meta.key].trim();
        return (
          <Grid item xs={12} sm={meta.width} key={meta.key}>
            <Typography variant="caption" color="text.secondary">
              {meta.label}
            </Typography>
            <Box
              sx={{
                mt: 0.25,
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-word',
                fontSize: 14,
                lineHeight: 1.6,
                color: text ? 'text.primary' : 'text.disabled',
              }}
            >
              {text || '未填写'}
            </Box>
          </Grid>
        );
      })}
    </Grid>
  );
}

/**
 * 「AI 生成将引用：xxx」提示条。
 * 缺失的字段用 warning 色高亮并标注「未填写」，点击直达患者详情页补充——
 * 空字段后端会填「（未提供）」，模型只能瞎猜，提前提示比生成后再解释有用得多。
 */
export function ClinicalCitationChips({
  patient,
  onEdit,
  keys = ['pastHistory', 'currentDiagnosis'],
  label = 'AI 生成将引用：',
}: {
  patient: Partial<Patient> | null | undefined;
  onEdit: () => void;
  keys?: ClinicalKey[];
  label?: string;
}) {
  if (!patient) return null;
  const values = clinicalFromPatient(patient);
  return (
    <Stack direction="row" spacing={0.75} alignItems="center" sx={{ mt: 0.75, flexWrap: 'wrap' }}>
      <Typography variant="caption" color="text.secondary">
        {label}
      </Typography>
      {keys.map((key) => {
        const name = CLINICAL_META.find((m) => m.key === key)?.label ?? key;
        const filled = values[key].trim() !== '';
        return (
          <Chip
            key={key}
            size="small"
            variant="outlined"
            color={filled ? 'success' : 'warning'}
            label={filled ? name : `${name}（未填写）`}
            onClick={onEdit}
          />
        );
      })}
    </Stack>
  );
}

