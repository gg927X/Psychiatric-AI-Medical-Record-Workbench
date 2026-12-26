/**
 * 首次登录分步引导弹窗。
 * 说明：4 步顺序固定，文案前端内置；最后一步「我知道了」回调 onFinish（落库完成态），
 *       X / 第一步「关闭」回调 onClose（仅关闭，下次登录仍会弹出）。
 */
import { useEffect, useState } from 'react';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import MobileStepper from '@mui/material/MobileStepper';
import Typography from '@mui/material/Typography';
import KeyboardArrowLeftIcon from '@mui/icons-material/KeyboardArrowLeft';
import KeyboardArrowRightIcon from '@mui/icons-material/KeyboardArrowRight';

interface GuideStep {
  title: string;
  body: string;
}

/** 引导步骤（顺序固定：① 添加 API → ② 病历生成 → ③ 检验分析 → ④ 检查分析） */
const STEPS: GuideStep[] = [
  {
    title: '如何添加 API',
    body:
      '进入「系统设置」页，填写你的模型 API Key 并保存，可点击「测试连接」验证是否可用。\n' +
      '系统默认使用 DeepSeek，同时支持 OpenAI 兼容接口（通义 / Moonshot / Ollama 等）。\n' +
      '未配置 Key 时点击生成或分析，会提示前往设置页配置。',
  },
  {
    title: '病历生成功能介绍',
    body:
      '在「患者管理」选择患者后进入「病历生成」，系统会自动引用该患者的档案资料（主诉、现病史、' +
      '既往史、目前诊断、精神检查、目前用药）生成模拟病历。\n' +
      '诊断、病情要点与目前用药可在生成前临时修改，仅影响本次生成；\n' +
      '生成结果可编辑、一键复制并保存到历史。',
  },
  {
    title: '检验分析功能介绍',
    body:
      '在「检验分析」中可拉取或导入患者的检验报告，查看单项指标与异常标记。\n' +
      '选择一份报告可让 AI 生成检验解读；选择多份报告可进行纵向趋势分析，观察指标随时间的升降变化。',
  },
  {
    title: '检查分析功能介绍',
    body:
      '在「检查分析」中可拉取患者的影像（RIS）报告。\n' +
      '对单份报告可进行 AI 解读，对多份报告可进行综合评估。\n' +
      '分析结果仅基于报告文本，供临床参考，须由医师审核后使用。',
  },
];

export interface OnboardingGuideDialogProps {
  open: boolean;
  /** 关闭但不标记完成（下次登录仍自动弹出） */
  onClose: () => void;
  /** 走到最后一步点「我知道了」：标记完成并关闭 */
  onFinish: () => void;
}

export default function OnboardingGuideDialog({ open, onClose, onFinish }: OnboardingGuideDialogProps) {
  const [activeStep, setActiveStep] = useState(0);

  // 每次重新打开都从头开始，避免上次浏览到一半的记忆造成困惑
  useEffect(() => {
    if (open) setActiveStep(0);
  }, [open]);

  const step = STEPS[activeStep];
  const isLast = activeStep === STEPS.length - 1;

  function handleNext() {
    if (isLast) {
      onFinish();
      return;
    }
    setActiveStep((s) => s + 1);
  }

  function handleBack() {
    if (activeStep === 0) {
      onClose();
      return;
    }
    setActiveStep((s) => s - 1);
  }

  return (
    <Dialog open={open} onClose={onClose} maxWidth="sm" fullWidth>
      <DialogTitle>{step.title}</DialogTitle>
      <DialogContent dividers sx={{ minHeight: 180 }}>
        <Typography variant="body1" sx={{ whiteSpace: 'pre-wrap', lineHeight: 1.9 }}>
          {step.body}
        </Typography>
      </DialogContent>
      <MobileStepper
        variant="dots"
        steps={STEPS.length}
        position="static"
        activeStep={activeStep}
        sx={{ background: 'transparent', px: 2, py: 1.5, borderTop: '1px solid', borderColor: 'divider' }}
        backButton={
          <Button size="small" onClick={handleBack} startIcon={<KeyboardArrowLeftIcon />} color="inherit">
            {activeStep === 0 ? '关闭' : '上一步'}
          </Button>
        }
        nextButton={
          <Button
            size="small"
            variant="contained"
            onClick={handleNext}
            endIcon={isLast ? undefined : <KeyboardArrowRightIcon />}
          >
            {isLast ? '我知道了' : '下一步'}
          </Button>
        }
      />
    </Dialog>
  );
}
