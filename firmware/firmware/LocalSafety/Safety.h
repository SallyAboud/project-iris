#pragma once
#include <stdint.h>
#include <math.h>

// Feed calibrated cm at 10 Hz. NAN indicates a missing measurement.
struct RangeFilter {
 float samples[3]={NAN,NAN,NAN};
 uint8_t index=0;
 float push(float x,float low,float high){
   const bool valid=isfinite(x)&&x>=low&&x<=high;
   samples[index]=valid?x:NAN;index=(index+1)%3;
   if(!valid)return NAN;
   float a=samples[0], b=samples[1], c=samples[2];
   if(isnan(a)||isnan(b)||isnan(c))return x;
   return fmaxf(fminf(a,b),fminf(fmaxf(a,b),c));
 }
};
struct Safety{
 RangeFilter us,ir;
 float warning=150,close=100,critical=50,distance=NAN;
 unsigned level=0;
 uint32_t since=0;
 bool configure(float a,float b,float c){
   if(!(a<=400&&a>b&&b>c&&c>=2))return false;
   warning=a;close=b;critical=c;return true;
 }
 void update(uint32_t t,float echo,float sharp){
   distance=fminf(us.push(echo,2,400),ir.push(sharp,10,80));
   unsigned next=distance<critical?3:distance<=close?2:distance<=warning?1:0;
   if(level!=next)since=t;
   level=next;
 }
 bool motor(uint32_t t)const{
   uint32_t elapsed=t-since, phase=elapsed%600;
   return level==3?elapsed%500<400:level==2?(phase<80||(phase>=160&&phase<240)):level==1&&elapsed%1000<80;
 }
};
struct Button{
 bool raw=false,down=false,pending=false;
 uint32_t change=0,press=0;
 // Sample each loop. Return 1 for cancel and 2 for SOS.
 int tick(uint32_t now,bool low){
   if(low!=raw){raw=low;change=now;}
   if(pending&&now-press>400){pending=false;return 1;}
   if(now-change<30||raw==down)return 0;
   down=raw;
   if(!down)return 0;
   if(pending){pending=false;return 2;}
   press=now;pending=true;return 0;
 }
};
