param(
  [string]$Src = "web\public\assets\images\ds_pic.jpg",
  [string]$Dst = "web\public\assets\images\ds_pic_cut.png",
  [int]$MaxSize = 560,
  [int]$Thresh = 232
)

Add-Type -AssemblyName System.Drawing

$code = @'
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Collections.Generic;
using System.Runtime.InteropServices;

public static class IllustCutter
{
    public static string Run(string src, string dst, int maxSize, int thresh)
    {
        using (Bitmap origin = new Bitmap(src))
        {
            int w = origin.Width, h = origin.Height;
            double sc = Math.Min(1.0, (double)maxSize / (double)Math.Max(w, h));
            int nw = Math.Max(2, (int)Math.Round(w * sc));
            int nh = Math.Max(2, (int)Math.Round(h * sc));

            using (Bitmap bmp = new Bitmap(nw, nh, PixelFormat.Format32bppArgb))
            {
                using (Graphics g = Graphics.FromImage(bmp))
                {
                    g.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic;
                    g.PixelOffsetMode = System.Drawing.Drawing2D.PixelOffsetMode.HighQuality;
                    g.DrawImage(origin, 0, 0, nw, nh);
                }

                BitmapData bd = bmp.LockBits(new Rectangle(0, 0, nw, nh), ImageLockMode.ReadWrite, PixelFormat.Format32bppArgb);
                int stride = bd.Stride;
                int bytes = stride * nh;
                byte[] buf = new byte[bytes];
                Marshal.Copy(bd.Scan0, buf, 0, bytes);

                bool[] bg = new bool[nw * nh];
                Queue<int> q = new Queue<int>();

                for (int x = 0; x < nw; x++) { EnqueueIfWhite(buf, stride, nw, nh, thresh, bg, q, x, 0); EnqueueIfWhite(buf, stride, nw, nh, thresh, bg, q, x, nh - 1); }
                for (int y = 0; y < nh; y++) { EnqueueIfWhite(buf, stride, nw, nh, thresh, bg, q, 0, y); EnqueueIfWhite(buf, stride, nw, nh, thresh, bg, q, nw - 1, y); }

                while (q.Count > 0)
                {
                    int id = q.Dequeue();
                    int cx = id % nw, cy = id / nw;
                    if (cx + 1 < nw) EnqueueIfWhite(buf, stride, nw, nh, thresh, bg, q, cx + 1, cy);
                    if (cx - 1 >= 0) EnqueueIfWhite(buf, stride, nw, nh, thresh, bg, q, cx - 1, cy);
                    if (cy + 1 < nh) EnqueueIfWhite(buf, stride, nw, nh, thresh, bg, q, cx, cy + 1);
                    if (cy - 1 >= 0) EnqueueIfWhite(buf, stride, nw, nh, thresh, bg, q, cx, cy - 1);
                }

                // alpha: background 0, foreground 1
                float[] a = new float[nw * nh];
                for (int i = 0; i < a.Length; i++) a[i] = bg[i] ? 0f : 1f;

                // feather: 3 box passes, radius 2
                float[] tmp = new float[nw * nh];
                int rad = 2;
                for (int pass = 0; pass < 3; pass++)
                {
                    for (int y = 0; y < nh; y++)
                    {
                        int row = y * nw;
                        for (int x = 0; x < nw; x++)
                        {
                            float s = 0f; int c = 0;
                            for (int d = -rad; d <= rad; d++) { int xx = x + d; if (xx < 0 || xx >= nw) continue; s += a[row + xx]; c++; }
                            tmp[row + x] = s / c;
                        }
                    }
                    for (int y = 0; y < nh; y++)
                    {
                        int row = y * nw;
                        for (int x = 0; x < nw; x++)
                        {
                            float s = 0f; int c = 0;
                            for (int d = -rad; d <= rad; d++) { int yy = y + d; if (yy < 0 || yy >= nh) continue; s += tmp[yy * nw + x]; c++; }
                            a[row + x] = s / c;
                        }
                    }
                }

                // write alpha back with a slight contrast curve (kill residual halo)
                for (int i = 0; i < a.Length; i++)
                {
                    float v = (a[i] - 0.18f) / 0.64f;
                    if (v < 0f) v = 0f;
                    if (v > 1f) v = 1f;
                    v = v * v * (3f - 2f * v); // smoothstep
                    int o = (i / nw) * stride + (i % nw) * 4;
                    buf[o + 3] = (byte)Math.Round(v * 255f);
                }

                Marshal.Copy(buf, 0, bd.Scan0, bytes);
                bmp.UnlockBits(bd);

                bmp.Save(dst, ImageFormat.Png);
                return nw + "x" + nh;
            }
        }
    }

    private static void EnqueueIfWhite(byte[] buf, int stride, int nw, int nh, int thresh, bool[] bg, Queue<int> q, int x, int y)
    {
        int id = y * nw + x;
        if (bg[id]) return;
        int o = y * stride + x * 4;
        if (buf[o] >= thresh && buf[o + 1] >= thresh && buf[o + 2] >= thresh)
        {
            bg[id] = true;
            q.Enqueue(id);
        }
    }
}
'@

Add-Type -TypeDefinition $code -ReferencedAssemblies System.Drawing

$srcPath = (Resolve-Path $Src).Path
$dstPath = Join-Path (Get-Location) $Dst
$size = [IllustCutter]::Run($srcPath, $dstPath, $MaxSize, $Thresh)
$info = Get-Item $dstPath
Write-Output "generated $dstPath ($size, $([math]::Round($info.Length/1024,1)) KB)"
