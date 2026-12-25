// Same Angle vision engine: SIFT features + calibrated two-view pose, built for WASM SIMD.
//  detect()  SIFT (Lowe 2004) keypoints with RootSIFT descriptors
//  match()   mutual nearest neighbour + ratio test
//  pose()    RANSAC over a Gauss-Newton 5-point essential solver (Botterill et al. 2011),
//            then a MAP bundle adjustment with one inverse depth per point. The depth prior
//            keeps it well posed right down to "camera is already in the right place".
#include <math.h>
#include <string.h>
#include <stdint.h>
#include <wasm_simd128.h>
#define EXP(n) __attribute__((export_name(#n)))
#define MAXW 1280
#define MAXH 1280
#define MAXK 1200
#define SLOTS 4
#define NL 3
#define PI 3.14159265358979f
typedef struct { float x,y,s,a; } KP;
static uint8_t input[MAXW*MAXH];
static KP kps[SLOTS][MAXK];
static int nk[SLOTS];
static uint8_t desc[SLOTS][MAXK][128] __attribute__((aligned(16)));
static int16_t d16[2][MAXK][128] __attribute__((aligned(16)));
#define ARENA (150*1024*1024/4)
static float arena[ARENA] __attribute__((aligned(16)));
EXP(input_ptr) uint8_t* input_ptr(void){return input;}
EXP(kp_ptr) KP* kp_ptr(int s){return kps[s];}
EXP(kp_count) int kp_count(int s){return nk[s];}

// ---------- blur ----------
static float rowbuf[MAXW*2+128];
static void blur(const float*src,float*dst,float*tmp,int w,int h,float sigma){
  int r=(int)ceilf(sigma*3.2f); if(r<1)r=1; if(r>30)r=30;
  float k[31],sum=0; for(int i=0;i<=r;i++){k[i]=expf(-0.5f*i*i/(sigma*sigma)); sum+=i?2*k[i]:k[i];}
  for(int i=0;i<=r;i++)k[i]/=sum;
  for(int y=0;y<h;y++){
    const float*s=src+y*w; float*p=rowbuf+r,*o=tmp+y*w;
    memcpy(p,s,w*4); for(int i=1;i<=r;i++){p[-i]=s[i<w?i:w-1]; p[w-1+i]=s[w-1-i>=0?w-1-i:0];}
    int x=0; for(;x+4<=w;x+=4){ v128_t a=wasm_f32x4_mul(wasm_v128_load(p+x),wasm_f32x4_splat(k[0]));
      for(int i=1;i<=r;i++) a=wasm_f32x4_add(a,wasm_f32x4_mul(wasm_f32x4_add(wasm_v128_load(p+x-i),wasm_v128_load(p+x+i)),wasm_f32x4_splat(k[i])));
      wasm_v128_store(o+x,a);} 
    for(;x<w;x++){float a=p[x]*k[0]; for(int i=1;i<=r;i++)a+=(p[x-i]+p[x+i])*k[i]; o[x]=a;}
  }
  const float*up[31],*dn[31];
  for(int y=0;y<h;y++){
    for(int i=1;i<=r;i++){int u=y-i,d=y+i; if(u<0)u=-u; if(d>=h)d=2*h-2-d; if(u>=h)u=h-1; if(d<0)d=0; up[i]=tmp+u*w; dn[i]=tmp+d*w;}
    const float*c=tmp+y*w; float*o=dst+y*w; int x=0;
    for(;x+4<=w;x+=4){ v128_t a=wasm_f32x4_mul(wasm_v128_load(c+x),wasm_f32x4_splat(k[0]));
      for(int i=1;i<=r;i++) a=wasm_f32x4_add(a,wasm_f32x4_mul(wasm_f32x4_add(wasm_v128_load(up[i]+x),wasm_v128_load(dn[i]+x)),wasm_f32x4_splat(k[i])));
      wasm_v128_store(o+x,a);} 
    for(;x<w;x++){float a=c[x]*k[0]; for(int i=1;i<=r;i++)a+=(up[i][x]+dn[i][x])*k[i]; o[x]=a;}
  }
}
static inline float fatan2(float y,float x){ // returns bins of a full turn, 0..1
  float ax=fabsf(x),ay=fabsf(y),a=(ax<ay?ax:ay)/((ax>ay?ax:ay)+1e-12f),s=a*a;
  float r=((-0.0464964749f*s+0.15931422f)*s-0.327622764f)*s*a+a;
  if(ay>ax)r=1.57079637f-r; if(x<0)r=PI-r; if(y<0)r=2*PI-r; r*=1/(2*PI); return r>=1?0:r; }

static float elut[1025]; static inline float nexp(float v){int i=(int)(v*128);return i>1023?0:elut[i];} // exp(-v), v in 0..8
// ---------- detection ----------
typedef struct { float x,y,sig,resp; int o,l; } Cand; // coords in octave pixels
static Cand cand[60000]; static int nc;
static float *G[10][NL+3]; static int OW[10],OH[10];
static int refine(float**D,int w,int h,int l,int x,int y,Cand*c,float ct){
  float dx=0,dy=0,ds=0,gx=0,gy=0,gs=0; 
  for(int it=0;;it++){
    const float*a=D[l-1]+y*w+x,*b=D[l]+y*w+x,*d=D[l+1]+y*w+x;
    gx=.5f*(b[1]-b[-1]);gy=.5f*(b[w]-b[-w]);gs=.5f*(d[0]-a[0]);
    float v=2*b[0],xx=b[1]+b[-1]-v,yy=b[w]+b[-w]-v,ss=d[0]+a[0]-v;
    float xy=.25f*(b[w+1]-b[w-1]-b[-w+1]+b[-w-1]),xs=.25f*(d[1]-d[-1]-a[1]+a[-1]),ys=.25f*(d[w]-d[-w]-a[w]+a[-w]);
    float A=yy*ss-ys*ys,B=xy*ss-ys*xs,C=xy*ys-yy*xs,det=xx*A-xy*B+xs*C; if(fabsf(det)<1e-12f)return 0;
    dx=-(gx*A-xy*(gy*ss-ys*gs)+xs*(gy*ys-yy*gs))/det;
    dy=-(xx*(gy*ss-ys*gs)-gx*B+xs*(xy*gs-gy*xs))/det;
    ds=-(xx*(yy*gs-gy*ys)-xy*(xy*gs-gy*xs)+gx*C)/det;
    if(fabsf(dx)<.5f&&fabsf(dy)<.5f&&fabsf(ds)<.5f){
      float val=b[0]+.5f*(gx*dx+gy*dy+gs*ds); if(fabsf(val)*NL<ct)return 0;
      float tr=xx+yy,dt=xx*yy-xy*xy; if(dt<=0||tr*tr*10>=121*dt)return 0;
      c->x=x+dx;c->y=y+dy;c->l=l;c->sig=1.6f*powf(2,(l+ds)/NL);c->resp=fabsf(val);return 1; }
    if(it>=4)return 0;
    if(fabsf(dx)>4||fabsf(dy)>4||fabsf(ds)>3)return 0;
    x+=(int)roundf(dx);y+=(int)roundf(dy);l+=(int)roundf(ds);
    if(l<1||l>NL||x<5||y<5||x>=w-5||y>=h-5)return 0;
  }
}
static void describe(const float*g,int w,int h,float px,float py,float s,float ang,uint8_t*out){
  float hw=3*s,ca=cosf(ang),sa=sinf(ang); int R=(int)(hw*1.41421356f*2.5f+.5f);
  float st=s/1.25f; float H[6][6][8]; memset(H,0,sizeof H); int n=(int)(R/st);
  float cs=ca*st/hw,ss=sa*st/hw,ab=ang*(8/(2*PI)); for(int j=-n;j<=n;j++)for(int i=-n;i<=n;i++){
    float rx=cs*i+ss*j,ry=cs*j-ss*i; if(rx<=-2.5f||rx>=2.5f||ry<=-2.5f||ry>=2.5f)continue; float ox=i*st,oy=j*st,bx=rx+2.5f,by=ry+2.5f;
    int x=(int)(px+ox+.5f),y=(int)(py+oy+.5f); if(x<1||y<1||x>=w-1||y>=h-1)continue;
    const float*p=g+y*w+x; float gx=p[1]-p[-1],gy=p[w]-p[-w],m=sqrtf(gx*gx+gy*gy)*nexp((rx*rx+ry*ry)/8);
    float o=fatan2(gy,gx)*8-ab; if(o<0)o+=8;
    int x0=(int)bx-1,y0=(int)by-1,o0=(int)o; float fx=bx-1-x0,fy=by-1-y0,fo=o-o0; int o1=(o0+1)&7; o0&=7;
    float a=m*(1-fy),b=m*fy; float*q=H[y0+1][x0+1],*q1=H[y0+1][x0+2],*r=H[y0+2][x0+1],*r1=H[y0+2][x0+2];
    q[o0]+=a*(1-fx)*(1-fo);q[o1]+=a*(1-fx)*fo;q1[o0]+=a*fx*(1-fo);q1[o1]+=a*fx*fo;
    r[o0]+=b*(1-fx)*(1-fo);r[o1]+=b*(1-fx)*fo;r1[o0]+=b*fx*(1-fo);r1[o1]+=b*fx*fo;
  }
  float d[128],nn=0;int k=0; for(int y=1;y<5;y++)for(int x=1;x<5;x++)for(int o=0;o<8;o++){d[k]=H[y][x][o];nn+=d[k]*d[k];k++;}
  float t=.2f*sqrtf(nn),l1=1e-9f; for(k=0;k<128;k++){if(d[k]>t)d[k]=t;l1+=d[k];}
  for(k=0;k<128;k++){float v=sqrtf(d[k]/l1)*400; out[k]=v>255?255:(uint8_t)(v+.5f);} // RootSIFT
}
static void sel(Cand*c,int n,int k){ // quickselect: strongest k first
  int lo=0,hi=n-1; while(lo<hi){float p=c[(lo+hi)/2].resp;int i=lo,j=hi; while(i<=j){while(c[i].resp>p)i++;while(c[j].resp<p)j--; if(i<=j){Cand t=c[i];c[i]=c[j];c[j]=t;i++;j--;}} if(k<=j)hi=j;else if(k>=i)lo=i;else break;}
}
EXP(detect) int detect(int w,int h,int up,int maxk,float contrast,int slot){
  size_t off=0; if(!elut[0])for(int i=0;i<1025;i++)elut[i]=expf(-(i+.5f)/128);
  #define AL(n) (arena+off); off+=((n)+3)&~3u
  int W=up?w*2:w,Hh=up?h*2:h; float*base=AL(W*Hh); float*tmp=AL(W*Hh); float*b2=AL(W*Hh);
  if(up){ for(int y=0;y<Hh;y++){ float fy=(y-.5f)/2; if(fy<0)fy=0; int y0=(int)fy,y1=y0+1<h?y0+1:h-1; fy-=y0;
      for(int x=0;x<W;x++){ float fx=(x-.5f)/2; if(fx<0)fx=0; int x0=(int)fx,x1=x0+1<w?x0+1:w-1; fx-=x0;
        b2[y*W+x]=(input[y0*w+x0]*(1-fx)+input[y0*w+x1]*fx)*(1-fy)+(input[y1*w+x0]*(1-fx)+input[y1*w+x1]*fx)*fy; } } }
  else for(int i=0;i<w*h;i++)b2[i]=input[i];
  float cs=up?1.0f:.5f; blur(b2,base,tmp,W,Hh,sqrtf(1.6f*1.6f-cs*cs));
  int no=0; float k=powf(2,1.f/NL),sg[NL+3]; for(int i=1;i<NL+3;i++){float a=1.6f*powf(k,i-1);sg[i]=a*sqrtf(k*k-1);}
  nc=0; float ct=contrast*255; int cw=W,ch=Hh; float*first=base;
  for(int o=0;o<8&&cw>=24&&ch>=24;o++){
    OW[o]=cw;OH[o]=ch;no=o+1; G[o][0]=first; float*D[NL+2];
    for(int i=1;i<NL+3;i++){G[o][i]=AL(cw*ch); blur(G[o][i-1],G[o][i],tmp,cw,ch,sg[i]);}
    size_t keep=off;
    for(int i=0;i<NL+2;i++){D[i]=AL(cw*ch); const float*a=G[o][i],*b=G[o][i+1];float*d=D[i]; for(int q=0;q<cw*ch;q++)d[q]=b[q]-a[q];}
    float th=.5f*ct/NL; 
    for(int l=1;l<=NL;l++)for(int y=5;y<ch-5;y++){ const float*b=D[l]+y*cw,*a=D[l-1]+y*cw,*d=D[l+1]+y*cw;
      v128_t vt=wasm_f32x4_splat(th);
      for(int x=5;x<cw-5;x++){ while(x+4<=cw-5&&!wasm_v128_any_true(wasm_f32x4_gt(wasm_f32x4_abs(wasm_v128_load(b+x)),vt)))x+=4; if(x>=cw-5)break;
        float v=b[x]; if(fabsf(v)<=th)continue; int mx=1,mn=1; if(v>0?(v<b[x-1]||v<b[x+1]||v<a[x]||v<d[x]):(v>b[x-1]||v>b[x+1]||v>a[x]||v>d[x]))continue;
        if(v>0){mn=0; for(int j=-cw;j<=cw&&mx;j+=cw)for(int i=-1;i<=1;i++){int q=x+j+i; if(b[q]>v||a[q]>v||d[q]>v){mx=0;break;}}}
        else {mx=0; for(int j=-cw;j<=cw&&mn;j+=cw)for(int i=-1;i<=1;i++){int q=x+j+i; if(b[q]<v||a[q]<v||d[q]<v){mn=0;break;}}}
        if((mx||mn)&&nc<60000){cand[nc].o=o; if(refine(D,cw,ch,l,x,y,&cand[nc],ct))nc++;} } }
    off=keep; int nw=cw/2,nh=ch/2; if(nw<24||nh<24)break; float*nx=AL(nw*nh); const float*s=G[o][NL];
    for(int y=0;y<nh;y++)for(int x=0;x<nw;x++)nx[y*nw+x]=s[2*y*cw+2*x]; first=nx;cw=nw;ch=nh;
  }
  // spread: half the budget by strength, half by grid cell so weakly textured areas still count
  int n=0; float sc0=up?.5f:1; static uint8_t used[60000]; memset(used,0,nc);
  if(nc>maxk){ sel(cand,nc,maxk/2); if(nc>maxk*5){sel(cand+maxk/2,nc-maxk/2,maxk*9/2);nc=maxk*5;} int cell[64]={0}; int cap=maxk/2/48+1;
    for(int i=0;i<maxk/2;i++)used[i]=1;
    // remaining candidates, take top 'cap' per 8x6 cell via repeated passes on a strength-sorted prefix
    int m=nc-maxk/2; if(m>1){ Cand*c=cand+maxk/2; int gap=m; while(gap>1){gap=gap*10/13; if(gap<1)gap=1; for(int i=0;i+gap<m;i++)if(c[i].resp<c[i+gap].resp){Cand t=c[i];c[i]=c[i+gap];c[i+gap]=t;} }
      for(int i=1;i<m;i++){Cand t=c[i];int j=i; while(j>0&&c[j-1].resp<t.resp){c[j]=c[j-1];j--;}c[j]=t;} }
    int left=maxk-maxk/2; for(int i=maxk/2;i<nc&&left>0;i++){float s=sc0*(1<<cand[i].o);int cx=(int)(cand[i].x*s*8/w),cy=(int)(cand[i].y*s*6/h);int q=cy*8+cx; if(q<0||q>47)continue; if(cell[q]<cap){cell[q]++;used[i]=1;left--;}}
    for(int i=maxk/2;i<nc&&left>0;i++)if(!used[i]){used[i]=1;left--;}
  } else memset(used,1,nc);
  for(int i=0;i<nc&&n<maxk;i++){ if(!used[i])continue; Cand*c=&cand[i]; int cw=OW[c->o],ch=OH[c->o]; const float*g=G[c->o][c->l];
    float hist[36]={0},s=1.5f*c->sig,is2=1/(2*s*s); int R=(int)(3*s+.5f),ix=(int)(c->x+.5f),iy=(int)(c->y+.5f);
    int sp=R>9?2:1; for(int j=-R;j<=R;j+=sp){int y=iy+j; if(y<1||y>=ch-1)continue; for(int q=-R;q<=R;q+=sp){int x=ix+q; if(x<1||x>=cw-1)continue; const float*p=g+y*cw+x;float gx=p[1]-p[-1],gy=p[cw]-p[-cw];
      int b=(int)(fatan2(gy,gx)*36+.5f); if(b>=36)b=0; hist[b]+=sqrtf(gx*gx+gy*gy)*nexp((q*q+j*j)*is2);}}
    float t[36]; for(int p=0;p<2;p++){for(int b=0;b<36;b++)t[b]=.25f*hist[(b+35)%36]+.5f*hist[b]+.25f*hist[(b+1)%36]; memcpy(hist,t,sizeof t);}
    float mx=0; for(int b=0;b<36;b++)if(hist[b]>mx)mx=hist[b];
    float sc=sc0*(1<<c->o); 
    for(int b=0;b<36&&n<maxk;b++){float l=hist[(b+35)%36],r=hist[(b+1)%36],v=hist[b]; if(v<.8f*mx||v<=l||v<r)continue;
      float a=(b+.5f*(l-r)/(l-2*v+r))/36*2*PI; if(a<0)a+=2*PI;
      KP*kp=&kps[slot][n]; float off0=up?.25f:0; kp->x=c->x*sc-off0;kp->y=c->y*sc-off0;kp->s=c->sig*sc;kp->a=a; describe(g,cw,ch,c->x,c->y,c->sig,a,desc[slot][n]); n++; }
  }
  nk[slot]=n; return n;
}

// ---------- matching ----------
typedef struct { float x0,y0,x1,y1,ratio; int i,j; float w; } M;
static M ms[MAXK]; static int nm;
EXP(match_ptr) M* match_ptr(void){return ms;}
static inline int dot(const int16_t*a,const int16_t*b){ v128_t s=wasm_i32x4_splat(0); for(int i=0;i<128;i+=8)s=wasm_i32x4_add(s,wasm_i32x4_dot_i16x8(wasm_v128_load(a+i),wasm_v128_load(b+i)));
  return wasm_i32x4_extract_lane(s,0)+wasm_i32x4_extract_lane(s,1)+wasm_i32x4_extract_lane(s,2)+wasm_i32x4_extract_lane(s,3);}
EXP(match) int match(int A,int B,float ratio){
  int na=nk[A],nb=nk[B]; static int ba[MAXK],b1[MAXK],b2[MAXK],bb[MAXK],bbv[MAXK]; static int naa[MAXK],nbb[MAXK];
  for(int i=0;i<na;i++){for(int k=0;k<128;k++)d16[0][i][k]=desc[A][i][k];naa[i]=dot(d16[0][i],d16[0][i]);b1[i]=b2[i]=1<<30;ba[i]=-1;}
  for(int j=0;j<nb;j++){for(int k=0;k<128;k++)d16[1][j][k]=desc[B][j][k];nbb[j]=dot(d16[1][j],d16[1][j]);bbv[j]=1<<30;bb[j]=-1;}
  for(int i=0;i<na;i++)for(int j=0;j<nb;j++){int d=naa[i]+nbb[j]-2*dot(d16[0][i],d16[1][j]);
    if(d<b1[i]){ // a second orientation of the same point must not fail the ratio test
      int p=ba[i]; if(!(p>=0&&fabsf(kps[B][p].x-kps[B][j].x)<2&&fabsf(kps[B][p].y-kps[B][j].y)<2))b2[i]=b1[i]; b1[i]=d;ba[i]=j;}
    else if(d<b2[i]){int p=ba[i]; if(!(fabsf(kps[B][p].x-kps[B][j].x)<2&&fabsf(kps[B][p].y-kps[B][j].y)<2))b2[i]=d;}
    if(d<bbv[j]){bbv[j]=d;bb[j]=i;}}
  nm=0; for(int i=0;i<na;i++){int j=ba[i]; if(j<0||bb[j]!=i)continue; float r=sqrtf((float)b1[i]/(b2[i]+1)); if(r>ratio)continue; int dup=0;
    for(int q=0;q<nm&&!dup;q++)dup=fabsf(ms[q].x0-kps[A][i].x)<.5f&&fabsf(ms[q].y0-kps[A][i].y)<.5f; if(dup)continue;
    M m={kps[A][i].x,kps[A][i].y,kps[B][j].x,kps[B][j].y,r,i,j,0}; int q=nm++; while(q>0&&ms[q-1].ratio>r){ms[q]=ms[q-1];q--;} ms[q]=m; }
  return nm;
}

// ---------- pose ----------
typedef double V3[3]; typedef double M3[9];
static double P0[MAXK][2],P1[MAXK][2]; static uint8_t inl[MAXK]; static double rho[MAXK];
static uint32_t rng=1234567; static double rnd(void){rng^=rng<<13;rng^=rng>>17;rng^=rng<<5;return rng/4294967296.0;}
static void mul(const M3 a,const M3 b,M3 o){M3 r;for(int i=0;i<3;i++)for(int j=0;j<3;j++)r[i*3+j]=a[i*3]*b[j]+a[i*3+1]*b[3+j]+a[i*3+2]*b[6+j];memcpy(o,r,sizeof r);}
static void rodr(const V3 w,M3 R){double t2=w[0]*w[0]+w[1]*w[1]+w[2]*w[2],t=sqrt(t2),a=t<1e-6?1-t2/6:sin(t)/t,b=t<1e-6?.5-t2/24:(1-cos(t))/t2;
  double x=w[0],y=w[1],z=w[2]; R[0]=1-b*(y*y+z*z);R[1]=b*x*y-a*z;R[2]=b*x*z+a*y;R[3]=b*x*y+a*z;R[4]=1-b*(x*x+z*z);R[5]=b*y*z-a*x;R[6]=b*x*z-a*y;R[7]=b*y*z+a*x;R[8]=1-b*(x*x+y*y);}
static void ess(const M3 R,const V3 t,M3 E){for(int j=0;j<3;j++){double a=R[j],b=R[3+j],c=R[6+j];E[j]=t[1]*c-t[2]*b;E[3+j]=t[2]*a-t[0]*c;E[6+j]=t[0]*b-t[1]*a;}}
static int solve(double*A,double*b,int n){ for(int i=0;i<n;i++){int p=i;for(int r=i+1;r<n;r++)if(fabs(A[r*n+i])>fabs(A[p*n+i]))p=r; if(fabs(A[p*n+i])<1e-14)return 0;
    if(p!=i){for(int c=0;c<n;c++){double t=A[i*n+c];A[i*n+c]=A[p*n+c];A[p*n+c]=t;}double t=b[i];b[i]=b[p];b[p]=t;}
    for(int r=i+1;r<n;r++){double f=A[r*n+i]/A[i*n+i]; if(f==0)continue; for(int c=i;c<n;c++)A[r*n+c]-=f*A[i*n+c]; b[r]-=f*b[i];}}
  for(int i=n-1;i>=0;i--){double s=b[i];for(int c=i+1;c<n;c++)s-=A[i*n+c]*b[c];b[i]=s/A[i*n+i];} return 1;}
static void tangent(const V3 t,V3 a,V3 b){V3 e={0,0,0};int k=fabs(t[0])<fabs(t[1])?(fabs(t[0])<fabs(t[2])?0:2):(fabs(t[1])<fabs(t[2])?1:2);e[k]=1;
  a[0]=t[1]*e[2]-t[2]*e[1];a[1]=t[2]*e[0]-t[0]*e[2];a[2]=t[0]*e[1]-t[1]*e[0];double n=sqrt(a[0]*a[0]+a[1]*a[1]+a[2]*a[2]);for(int i=0;i<3;i++)a[i]/=n;
  b[0]=t[1]*a[2]-t[2]*a[1];b[1]=t[2]*a[0]-t[0]*a[2];b[2]=t[0]*a[1]-t[1]*a[0];}
static inline double sampson(const M3 E,int i,double*den){double x=P0[i][0],y=P0[i][1],u=P1[i][0],v=P1[i][1];
  double a=E[0]*x+E[1]*y+E[2],b=E[3]*x+E[4]*y+E[5],c=E[6]*x+E[7]*y+E[8],p=E[0]*u+E[3]*v+E[6],q=E[1]*u+E[4]*v+E[7];
  double d=sqrt(a*a+b*b+p*p+q*q)+1e-12; if(den)*den=d; return (u*a+v*b+c)/d;}
// one Gauss-Newton pass on the epipolar error; idx NULL = all inliers (robust weights, scale s)
static double gn(M3 R,V3 t,const int*idx,int n,int iters,double s,double damp){ double last=1e30;
  for(int it=0;it<iters;it++){ V3 ta,tb; tangent(t,ta,tb); M3 E,Ea,Eb; ess(R,t,E);ess(R,ta,Ea);ess(R,tb,Eb);
    double A[25]={0},g[5]={0},cost=0; 
    for(int k=0;k<n;k++){int i=idx?idx[k]:k; if(!idx&&!inl[i])continue; double d,r=sampson(E,i,&d); double x=P0[i][0],y=P0[i][1],u=P1[i][0],v=P1[i][1];
      double w=1; if(!idx){w=1/(1+(r*r)/(s*s));} cost+=w*r*r;
      V3 m={R[0]*x+R[1]*y+R[2],R[3]*x+R[4]*y+R[5],R[6]*x+R[7]*y+R[8]};
      V3 c={v*t[2]-t[1],t[0]-u*t[2],u*t[1]-v*t[0]}; // x1 x t ; r = c . Rm
      double J[5]={(m[1]*c[2]-m[2]*c[1])/d,(m[2]*c[0]-m[0]*c[2])/d,(m[0]*c[1]-m[1]*c[0])/d,
        (u*(Ea[0]*x+Ea[1]*y+Ea[2])+v*(Ea[3]*x+Ea[4]*y+Ea[5])+Ea[6]*x+Ea[7]*y+Ea[8])/d,
        (u*(Eb[0]*x+Eb[1]*y+Eb[2])+v*(Eb[3]*x+Eb[4]*y+Eb[5])+Eb[6]*x+Eb[7]*y+Eb[8])/d};
      for(int a=0;a<5;a++){g[a]-=w*J[a]*r;for(int b=0;b<5;b++)A[a*5+b]+=w*J[a]*J[b];} }
    for(int a=0;a<5;a++)A[a*6]+=damp+1e-9; if(!solve(A,g,5))return 1e30;
    double nw=sqrt(g[0]*g[0]+g[1]*g[1]+g[2]*g[2]); if(nw>.5){double f=.5/nw;for(int a=0;a<5;a++)g[a]*=f;}
    M3 dR; rodr(g,dR); mul(dR,R,R); double n2=0; for(int a=0;a<3;a++){t[a]+=g[3]*ta[a]+g[4]*tb[a];n2+=t[a]*t[a];} n2=1/sqrt(n2);for(int a=0;a<3;a++)t[a]*=n2;
    if(idx&&cost<1e-14)return cost; last=cost; }
  return last; }
static double score(const M3 R,const V3 t,int n,double th,int mark,int*cnt){M3 E;ess(R,t,E);double s=0,t2=th*th;int c=0;for(int i=0;i<n;i++){double r=sampson(E,i,0);r*=r;int k=r<t2;s+=k?r/t2:1;c+=k;if(mark)inl[i]=k;} if(cnt)*cnt=c;return s;}
static double triang(const M3 R,const V3 t,int i,double*par){ // inverse depth in the reference view, least squares on the reprojection
  double x=P0[i][0],y=P0[i][1],u=P1[i][0],v=P1[i][1]; double a=R[0]*x+R[1]*y+R[2],b=R[3]*x+R[4]*y+R[5],c=R[6]*x+R[7]*y+R[8];
  double e=t[0]-u*t[2],f=t[1]-v*t[2],p=u*c-a,q=v*c-b,den=e*e+f*f; if(par)*par=den; return den<1e-12?0:(e*p+f*q)/den; }
typedef struct {double r,w;} RW; static RW rw[MAXK];
static double wmed(int n){ for(int g=n/2;g>0;g/=2)for(int i=g;i<n;i++){RW t=rw[i];int j=i;while(j>=g&&rw[j-g].r>t.r){rw[j]=rw[j-g];j-=g;}rw[j]=t;} double s=0,h=0;for(int i=0;i<n;i++)s+=rw[i].w; for(int i=0;i<n;i++){h+=rw[i].w;if(h>=s/2)return rw[i].r;} return 1;}
static double centre(int i){double r2=P0[i][0]*P0[i][0]+P0[i][1]*P0[i][1];return exp(-r2/(2*.28*.28))+1e-4;}
static double ba(M3 R,V3 t,double*rh,int n,double f,int iters){ // MAP: pose + inverse depths
  const double sp=.7; double cost=0,lam=1e-3,best=1e30; int redo=0; M3 Rb;V3 tb; static double rb[MAXK]; memcpy(Rb,R,sizeof Rb);memcpy(tb,t,sizeof tb);memcpy(rb,rh,n*8);
  for(int it=0;it<=iters;it++){ double A[36]={0},g[6]={0}; cost=0; static double Hr[MAXK],br[MAXK],Hx[MAXK][6];
    for(int i=0;i<n;i++){ if(!inl[i])continue; double x=P0[i][0],y=P0[i][1],q=rh[i]; double a=R[0]*x+R[1]*y+R[2],b=R[3]*x+R[4]*y+R[5],c=R[6]*x+R[7]*y+R[8];
      double X=a+q*t[0],Y=b+q*t[1],Z=c+q*t[2]; if(Z<.05)Z=.05; double iz=1/Z,ex=(X*iz-P1[i][0])*f,ey=(Y*iz-P1[i][1])*f,e2=ex*ex+ey*ey;
      double w=e2<4?1:2/sqrt(e2); cost+=e2<4?e2:4*sqrt(e2)-4; double z2=iz*iz;
      double Jx[6],Jy[6]; // d/d(omega) with X' = omega x m, d/dt = q
            // omega x m = (wy*c-wz*b, wz*a-wx*c, wx*b-wy*a)
      double mX[3]={0,c,-b},mY[3]={-c,0,a},mZ[3]={b,-a,0}; 
      for(int k=0;k<3;k++){Jx[k]=f*(mX[k]*iz-X*z2*mZ[k]);Jy[k]=f*(mY[k]*iz-Y*z2*mZ[k]);}
      Jx[3]=f*q*iz;Jx[4]=0;Jx[5]=-f*q*X*z2;Jy[3]=0;Jy[4]=f*q*iz;Jy[5]=-f*q*Y*z2;
      double rx=f*(t[0]*iz-X*z2*t[2]),ry=f*(t[1]*iz-Y*z2*t[2]); double pr=(q-1)/sp; cost+=pr*pr;
      double h=w*(rx*rx+ry*ry)+1/(sp*sp),bb=-w*(rx*ex+ry*ey)-pr/sp; h*=1+lam; Hr[i]=h;br[i]=bb;
      for(int k=0;k<6;k++)Hx[i][k]=w*(Jx[k]*rx+Jy[k]*ry);
      for(int k=0;k<6;k++){g[k]+=-w*(Jx[k]*ex+Jy[k]*ey)-Hx[i][k]*bb/h; for(int l=0;l<6;l++)A[k*6+l]+=w*(Jx[k]*Jx[l]+Jy[k]*Jy[l])-Hx[i][k]*Hx[i][l]/h;} }
    if(cost<=best*(1+1e-9)){ if(!redo)lam*=.3; redo=0; best=cost;memcpy(Rb,R,sizeof Rb);memcpy(tb,t,sizeof tb);memcpy(rb,rh,n*8); }
    else { lam*=6; redo=1; memcpy(R,Rb,sizeof Rb);memcpy(t,tb,sizeof tb);memcpy(rh,rb,n*8); if(lam>1e4)break; continue; } // worse: go back, damp harder
    if(it==iters)break;
    for(int k=0;k<6;k++)A[k*7]=A[k*7]*(1+lam)+1e-6; if(!solve(A,g,6))break;
    for(int i=0;i<n;i++)if(inl[i]){double s=br[i];for(int k=0;k<6;k++)s-=Hx[i][k]*g[k];rh[i]+=s/Hr[i];if(rh[i]<-.02)rh[i]=-.02;if(rh[i]>20)rh[i]=20;}
    M3 dR;rodr(g,dR);mul(dR,R,R);for(int k=0;k<3;k++)t[k]+=g[3+k]; }
  memcpy(R,Rb,sizeof Rb);memcpy(t,tb,sizeof tb);memcpy(rh,rb,n*8); return best; }
// out: [0]inliers [1..9]R [10..12]t (units: distance to subject) [13]rms px [14..17] similarity a,b,tx,ty (cur->ref px) [18] sim rms px [19] seconds pass
static double out[24]; EXP(out_ptr) double* out_ptr(void){return out;}
EXP(hint_ptr) double* hint_ptr(void){static double h[13];return h;}
EXP(pose) int pose(int w,int h,int w1,int h1,double f0,double f1,int iters,int hint,double thpx){
  int n=nm; double L=w>h?w:h,L1=w1>h1?w1:h1; memset(out,0,sizeof out); if(n<8)return 0; f0*=L;f1*=L1; 
  for(int i=0;i<n;i++){P0[i][0]=(ms[i].x0-w*.5)/f0;P0[i][1]=(ms[i].y0-h*.5)/f0;P1[i][0]=(ms[i].x1-w1*.5)/f1;P1[i][1]=(ms[i].y1-h1*.5)/f1;}
  double th=thpx/f1,best=1e30; M3 R,Rb={1,0,0,0,1,0,0,0,1}; V3 t,tb={1,0,0}; int bc=0; rng=1234567;
  if(hint){double*H=hint_ptr();memcpy(R,H,72);double k=sqrt(H[9]*H[9]+H[10]*H[10]+H[11]*H[11]);for(int a=0;a<3;a++)t[a]=k>1e-4?H[9+a]/k:(a==0);
    double s=score(R,t,n,th*4,1,0); gn(R,t,0,n,4,th*2,0); s=score(R,t,n,th,0,&bc); best=s;memcpy(Rb,R,72);memcpy(tb,t,24);}
  int lim=iters; 
  for(int it=0;it<lim;it++){ int id[5]; int pool=n<20?n:20+(int)((n-20)*(double)(it+1)/(iters*.6)); if(pool>n)pool=n;
    for(int k=0;k<5;k++){int ok;do{ok=1;id[k]=(int)(rnd()*pool);for(int j=0;j<k;j++)if(id[j]==id[k])ok=0;}while(!ok);}
    // start from the rotation that carries one sample onto its match, plus a random step direction
    double*p=P0[id[0]],*q=P1[id[0]]; V3 w0={-(q[1]-p[1]),q[0]-p[0],0}; 
    double sx=0,cx=0; for(int k=1;k<5;k++){double ax=P0[id[k]][0]-p[0],ay=P0[id[k]][1]-p[1],bx=P1[id[k]][0]-q[0],by=P1[id[k]][1]-q[1];sx+=ax*by-ay*bx;cx+=ax*bx+ay*by;} double roll=atan2(sx,cx); 
    V3 wr={0,0,fabs(roll)<1?roll:0}; M3 a,b; rodr(w0,a);rodr(wr,b);mul(a,b,R); double z=rnd()*2-1,ph=rnd()*2*PI,rr=sqrt(1-z*z);t[0]=rr*cos(ph);t[1]=rr*sin(ph);t[2]=z;
    if(gn(R,t,id,5,8,1,1e-7)>1e-9)continue; int c; double s=score(R,t,n,th,0,&c);
    if(s<best){ best=s;bc=c;memcpy(Rb,R,72);memcpy(tb,t,24);
      score(R,t,n,th*1.5,1,0); gn(R,t,0,n,4,th,0); s=score(R,t,n,th,0,&c); if(s<best){best=s;bc=c;memcpy(Rb,R,72);memcpy(tb,t,24);}
      double e=(double)bc/n,p5=e*e*e*e*e*.4; int need=p5>.0005?(int)(log(.001)/log(1-p5))+20:iters; if(need<lim)lim=need>it+1?need:it+1; } }
  if(bc<8)return 0; memcpy(R,Rb,72);memcpy(t,tb,24); score(R,t,n,th*1.5,1,0); gn(R,t,0,n,6,th,0); int c; score(R,t,n,th*1.5,1,&c);
  int pos=0,neg=0; for(int i=0;i<n;i++)if(inl[i]){double pa,r=triang(R,t,i,&pa); if(r*r*pa*f1*f1<1)continue; if(r>0)pos++;else neg++;} if(neg>pos)for(int a=0;a<3;a++)t[a]=-t[a];
  // drop points behind the camera, then normalise so the subject sits at depth 1
  int m=0; for(int i=0;i<n;i++)if(inl[i]){double pa;rho[i]=triang(R,t,i,&pa); if(rho[i]*sqrt(pa)*f1<-3){inl[i]=0;continue;} rw[m].r=rho[i];rw[m++].w=centre(i);}
  if(m<8)return 0; double md=wmed(m); if(md<1e-3)md=1e-3; for(int i=0;i<n;i++)if(inl[i]){rho[i]/=md;if(rho[i]<0)rho[i]=0;if(rho[i]>10)rho[i]=10;} for(int a=0;a<3;a++)t[a]*=md;
  double c1=ba(R,t,rho,n,f1,14);
  { // second start: camera already in place, rotation only
    static double r2[MAXK]; M3 R2={1,0,0,0,1,0,0,0,1};V3 t2={0,0,0}; memcpy(R2,R,72); for(int i=0;i<n;i++)r2[i]=1; double c2=ba(R2,t2,r2,n,f1,14); if(c2<c1){memcpy(R,R2,72);memcpy(t,t2,24);memcpy(rho,r2,n*8);} }
  m=0; double e=0; for(int i=0;i<n;i++)if(inl[i]){rw[m].r=rho[i];rw[m++].w=centre(i); double x=P0[i][0],y=P0[i][1],q=rho[i],a=R[0]*x+R[1]*y+R[2]+q*t[0],b=R[3]*x+R[4]*y+R[5]+q*t[1],z=R[6]*x+R[7]*y+R[8]+q*t[2];double ex=a/z-P1[i][0],ey=b/z-P1[i][1];e+=ex*ex+ey*ey;}
  md=wmed(m); if(md<.05)md=.05; for(int a=0;a<3;a++)t[a]*=md;
  // similarity current -> reference, weighted to the subject, for playback alignment
  double A=0,B=0,W=0,mx=0,my=0,nx=0,ny=0,D=0; static double sw[MAXK]; double sa=1,sb=0,stx=0,sty=0,sr=0; for(int i=0;i<n;i++)sw[i]=inl[i]?centre(i):0;
  for(int it=0;it<8;it++){A=B=W=mx=my=nx=ny=D=0;for(int i=0;i<n;i++){double k=sw[i];W+=k;mx+=k*ms[i].x1;my+=k*ms[i].y1;nx+=k*ms[i].x0;ny+=k*ms[i].y0;}mx/=W;my/=W;nx/=W;ny/=W;
    for(int i=0;i<n;i++){double k=sw[i],x=ms[i].x1-mx,y=ms[i].y1-my,u=ms[i].x0-nx,v=ms[i].y0-ny;A+=k*(x*u+y*v);B+=k*(x*v-y*u);D+=k*(x*x+y*y);} sa=A/D;sb=B/D;stx=nx-sa*mx+sb*my;sty=ny-sb*mx-sa*my; sr=0;
    double sg=.012*L; for(int i=0;i<n;i++)if(inl[i]){double u=sa*ms[i].x1-sb*ms[i].y1+stx-ms[i].x0,v=sb*ms[i].x1+sa*ms[i].y1+sty-ms[i].y0,r2=u*u+v*v;sr+=centre(i)*r2;double q=1/(1+r2/(sg*sg));sw[i]=centre(i)*q*q;}}
  out[0]=m;memcpy(out+1,R,72);memcpy(out+10,t,24);out[13]=sqrt(e/m)*f1;out[14]=sa;out[15]=sb;out[16]=stx;out[17]=sty;out[18]=sqrt(sr/W);out[19]=n; for(int i=0;i<n;i++)ms[i].w=inl[i]?rho[i]/md:-1;
  return m;
}
