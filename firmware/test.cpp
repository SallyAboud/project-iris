#include "LocalSafety/Safety.h"
#include <cassert>
int main(){
 Safety s;
 assert(!s.configure(10,20,5)&&s.configure(150,100,50));
 s.update(0,151,NAN);assert(!s.level);
 s.update(100,150,NAN);assert(s.level==1&&s.motor(100));
 s.update(200,20,NAN);assert(s.level==1); // isolate noisy outlier
 s.update(300,180,50);assert(s.level==2);
 s.update(400,200,49);assert(s.level==3&&s.motor(400)&&!s.motor(810));
 s.update(500,0,84);assert(isnan(s.distance)&&!s.level);
 s.update(600,100,-4);assert(s.level==2);
 Button b;assert(!b.tick(1,true)&&!b.tick(40,true)&&!b.tick(90,false)&&!b.tick(130,false));
 assert(b.tick(450,false)==1);assert(!b.tick(500,true)&&!b.tick(530,true));
 b.tick(550,false);b.tick(590,false);b.tick(630,true);assert(b.tick(670,true)==2);
}
