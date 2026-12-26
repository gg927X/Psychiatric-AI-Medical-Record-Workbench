/**
 * 系统设置 · 更新历史。
 * 面向使用者展示每个版本带来的可见变化。
 */
import Accordion from '@mui/material/Accordion';
import AccordionDetails from '@mui/material/AccordionDetails';
import AccordionSummary from '@mui/material/AccordionSummary';
import Box from '@mui/material/Box';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Chip from '@mui/material/Chip';
import Divider from '@mui/material/Divider';
import List from '@mui/material/List';
import ListItem from '@mui/material/ListItem';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import CheckCircleOutlineIcon from '@mui/icons-material/CheckCircleOutline';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import { APP_VERSION } from '../buildInfo';
import { EARLY_DEVELOPMENT_HISTORY, UPDATE_HISTORY } from '../content/updateHistory';

/** 早期版本记录按日期倒序展示（同一天的记录保留原顺序） */
const EARLY_HISTORY_DESC = EARLY_DEVELOPMENT_HISTORY.slice().sort((a, b) =>
  b.date.localeCompare(a.date),
);

export default function UpdateHistoryCard() {
  return (
    <Card variant="outlined">
      <CardContent>
        <Stack spacing={1}>
          {UPDATE_HISTORY.map((entry, index) => {
            const current = entry.version === APP_VERSION;
            return (
              <Accordion
                key={entry.version}
                defaultExpanded={index === 0}
                disableGutters
                variant="outlined"
                sx={{
                  borderColor: current ? 'rgba(216,180,106,0.42)' : 'divider',
                  '&:before': { display: 'none' },
                }}
              >
                <AccordionSummary expandIcon={<ExpandMoreIcon />}>
                  <Stack
                    direction="row"
                    spacing={1}
                    alignItems="center"
                    useFlexGap
                    flexWrap="wrap"
                    sx={{ width: '100%', pr: 1 }}
                  >
                    <Chip
                      size="small"
                      color={current ? 'primary' : 'default'}
                      variant={current ? 'filled' : 'outlined'}
                      label={`v${entry.version}`}
                    />
                    <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>
                      {entry.title}
                    </Typography>
                    {current ? (
                      <Chip
                        size="small"
                        color="success"
                        variant="outlined"
                        label="当前版本"
                        sx={{ height: 20, fontSize: 10 }}
                      />
                    ) : null}
                    <Box sx={{ flexGrow: 1 }} />
                    <Typography variant="caption" color="text.secondary">
                      {entry.date}
                    </Typography>
                  </Stack>
                </AccordionSummary>
                <AccordionDetails sx={{ pt: 0 }}>
                  <List dense disablePadding>
                    {entry.items.map((item) => (
                      <ListItem key={item} disableGutters sx={{ alignItems: 'flex-start', py: 0.4 }}>
                        <CheckCircleOutlineIcon
                          sx={{ fontSize: 16, color: 'rgba(216,180,106,0.8)', mr: 1, mt: '2px', flexShrink: 0 }}
                        />
                        <Typography variant="body2" sx={{ color: 'text.secondary', lineHeight: 1.7 }}>
                          {item}
                        </Typography>
                      </ListItem>
                    ))}
                  </List>
                </AccordionDetails>
              </Accordion>
            );
          })}
        </Stack>

        {EARLY_DEVELOPMENT_HISTORY.length > 0 ? (
          <Box sx={{ mt: 2 }}>
            <Divider sx={{ mb: 1.5 }} />
            <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>
              早期版本
            </Typography>
            <Stack spacing={1} sx={{ mt: 1 }}>
              {EARLY_HISTORY_DESC.map((entry) => (
                <Accordion
                  key={`${entry.date}-${entry.title}`}
                  disableGutters
                  variant="outlined"
                  sx={{ '&:before': { display: 'none' } }}
                >
                  <AccordionSummary expandIcon={<ExpandMoreIcon />}>
                    <Stack
                      direction="row"
                      spacing={1}
                      alignItems="center"
                      sx={{ width: '100%', pr: 1 }}
                    >
                      <Chip size="small" variant="outlined" label={entry.date} />
                      <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>
                        {entry.title}
                      </Typography>
                    </Stack>
                  </AccordionSummary>
                  <AccordionDetails sx={{ pt: 0 }}>
                    <List dense disablePadding>
                      {entry.items.map((item) => (
                        <ListItem key={item} disableGutters sx={{ alignItems: 'flex-start', py: 0.4 }}>
                          <CheckCircleOutlineIcon
                            sx={{ fontSize: 16, color: 'rgba(216,180,106,0.8)', mr: 1, mt: '2px', flexShrink: 0 }}
                          />
                          <Typography variant="body2" sx={{ color: 'text.secondary', lineHeight: 1.7 }}>
                            {item}
                          </Typography>
                        </ListItem>
                      ))}
                    </List>
                  </AccordionDetails>
                </Accordion>
              ))}
            </Stack>
          </Box>
        ) : null}
      </CardContent>
    </Card>
  );
}
