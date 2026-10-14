// The deskew search's inner loop (pipeline.ts estimateSkew): one bilinear warp of
// the float32 ink thumbnail (cv2.warpAffine INTER_LINEAR, BORDER_CONSTANT 0, as
// imgops.ts warpAffineF32Constant computes it), its row sums (numpy's float32
// pairwise sum) and the sum of squared row differences. Same operations in the
// same order as the TypeScript: products of a float32 and an int or two
// float32s are exact in double, sums rounded to double then to float, exactly
// as JavaScript's Math.fround(a * b + c). Built with -ffp-contract=off (no fused
// multiply-adds), no fast-math: build.sh.

typedef unsigned int u32;

static float pairwise(const float *a, int n) {
  if (n < 8) {
    float res = 0.0f;
    for (int i = 0; i < n; i++) res = res + a[i];
    return res;
  }
  if (n <= 128) {
    float r0 = a[0], r1 = a[1], r2 = a[2], r3 = a[3], r4 = a[4], r5 = a[5], r6 = a[6], r7 = a[7];
    int i = 8;
    const int end = n - (n % 8);
    for (; i < end; i += 8) {
      r0 = r0 + a[i];
      r1 = r1 + a[i + 1];
      r2 = r2 + a[i + 2];
      r3 = r3 + a[i + 3];
      r4 = r4 + a[i + 4];
      r5 = r5 + a[i + 5];
      r6 = r6 + a[i + 6];
      r7 = r7 + a[i + 7];
    }
    float res = ((r0 + r1) + (r2 + r3)) + ((r4 + r5) + (r6 + r7));
    for (; i < n; i++) res = res + a[i];
    return res;
  }
  int n2 = n / 2;
  n2 -= n2 % 8;
  return pairwise(a, n2) + pairwise(a + n2, n - n2);
}

static inline float lerp(float f, float p0, float p1) {
  return (float)((double)f * (double)(p1 - p0) + (double)p0);
}

static inline int ifloor(float v) {
  int i = (int)v;
  return (float)i > v ? i - 1 : i;
}

/** Warp src (w x h) by the inverse map m into out; vecEnd: first x of OpenCV's scalar tail. */
static void warp(const float *src, int w, int h, const float *m, int vecEnd, float *out) {
  const float m0 = m[0], m1 = m[1], m2 = m[2], m3 = m[3], m4 = m[4], m5 = m[5];
  for (int y = 0; y < h; y++) {
    const float ym1 = (float)((double)y * m1);
    const float ym4 = (float)((double)y * m4);
    const float Mx = ym1 + m2;
    const float My = ym4 + m5;
    float *o = out + y * w;
    for (int x = 0; x < w; x++) {
      float sx, sy;
      if (x < vecEnd) {
        sx = (float)((double)m0 * x + (double)Mx);
        sy = (float)((double)m3 * x + (double)My);
      } else {
        sx = (float)((double)(float)((double)x * m0 + (double)ym1) + (double)m2);
        sy = (float)((double)(float)((double)x * m3 + (double)ym4) + (double)m5);
      }
      const int ix = ifloor(sx);
      const int iy = ifloor(sy);
      const float fx = (float)((double)sx - ix);
      const float fy = (float)((double)sy - iy);
      float p00, p01, p10, p11;
      if (ix >= 0 && iy >= 0 && ix < w - 1 && iy < h - 1) {
        const float *r = src + iy * w + ix;
        p00 = r[0];
        p01 = r[1];
        p10 = r[w];
        p11 = r[w + 1];
      } else {
        if (ix < -1 || ix >= w || iy < -1 || iy >= h) {
          o[x] = 0.0f;
          continue;
        }
        const int in0 = iy >= 0, in1 = iy + 1 < h, inL = ix >= 0, inR = ix + 1 < w;
        const float *r0 = src + iy * w, *r1 = r0 + w;
        p00 = in0 && inL ? r0[ix] : 0.0f;
        p01 = in0 && inR ? r0[ix + 1] : 0.0f;
        p10 = in1 && inL ? r1[ix] : 0.0f;
        p11 = in1 && inR ? r1[ix + 1] : 0.0f;
      }
      const float v0 = lerp(fx, p00, p01);
      const float v1 = lerp(fx, p10, p11);
      o[x] = lerp(fy, v0, v1);
    }
  }
}

/**
 * The sharpness of the page rotated by the inverse map m: sum over rows of
 * (rowsum[y+1] - rowsum[y])^2, every sum numpy's float32 pairwise sum.
 * work: w * h + 2 * h floats.
 */
__attribute__((export_name("sharpness"))) float sharpness(const float *src, int w, int h,
                                                          const float *m, int vecEnd,
                                                          float *work) {
  float *img = work;
  float *p = work + w * h;
  float *d = p + h;
  warp(src, w, h, m, vecEnd, img);
  for (int y = 0; y < h; y++) p[y] = pairwise(img + y * w, w);
  for (int y = 0; y + 1 < h; y++) {
    const float v = p[y + 1] - p[y];
    d[y] = v * v;
  }
  return pairwise(d, h - 1);
}

extern unsigned char __heap_base;
__attribute__((export_name("heap_base"))) u32 heap_base(void) { return (u32)&__heap_base; }
