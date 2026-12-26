import { useEffect } from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { CssBaseline, ThemeProvider } from '@mui/material';
import { SnackbarProvider, useSnackbar } from 'notistack';
import App from './App';
import { consoleTheme } from './consoleTheme';
import { setNotifier } from './api/notify';
import ConfirmDialogHost from './components/ConfirmDialogHost';
import './index.css';

/** 把 notistack（MUI Snackbar）注入到非组件环境（axios 拦截器等） */
function NotifierBridge() {
  const { enqueueSnackbar } = useSnackbar();

  useEffect(() => {
    setNotifier((message, variant) => {
      enqueueSnackbar(message, { variant, autoHideDuration: 3500 });
    });
  }, [enqueueSnackbar]);

  return null;
}

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <ThemeProvider theme={consoleTheme}>
    <CssBaseline />
    <SnackbarProvider
      maxSnack={3}
      autoHideDuration={3500}
      anchorOrigin={{ vertical: 'top', horizontal: 'right' }}
      domRoot={document.body}
    >
      <NotifierBridge />
      <ConfirmDialogHost />
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </SnackbarProvider>
  </ThemeProvider>,
);
