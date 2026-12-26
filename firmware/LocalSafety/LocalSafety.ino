// ESP32 Arduino standalone bench sketch. Integrate these tasks into the main
// board firmware. Check voltage translation, motor driver and sensor calibration first.
#include <Arduino.h>
#include "Safety.h"
constexpr int TRIG=25,ECHO=26,IR=34,MOTOR=18,KEY=27;
Safety safety;
Button key;
volatile unsigned obstacle=0;
volatile uint32_t changeAt=0;
void samples(void*){
 TickType_t wake=xTaskGetTickCount();
 for(;;){
   digitalWrite(TRIG,LOW);delayMicroseconds(3);
   digitalWrite(TRIG,HIGH);delayMicroseconds(10);digitalWrite(TRIG,LOW);
   unsigned long us=pulseIn(ECHO,HIGH,25000);
   float volts=analogReadMilliVolts(IR)/1000.f;
   // Approximate only, replace with measured GP2Y0A21 transfer curve.
   float sharp=volts>.35f && volts<3.1f?27.86f/(volts-.1f):NAN;
   safety.update(millis(),us?us/58.f:NAN,sharp);
   changeAt=safety.since;obstacle=safety.level;
   Serial.printf("distance_cm=%.1f level=%u\n",safety.distance,obstacle);
   vTaskDelayUntil(&wake,pdMS_TO_TICKS(100));
 }
}
void setup(){
 Serial.begin(115200);pinMode(TRIG,OUTPUT);pinMode(ECHO,INPUT);
 pinMode(KEY,INPUT_PULLUP);pinMode(MOTOR,OUTPUT);digitalWrite(MOTOR,LOW);
 xTaskCreate(samples,"range",4096,nullptr,1,nullptr);
}
void loop(){
 uint32_t t=millis();Safety output;output.level=obstacle;output.since=changeAt;
 digitalWrite(MOTOR,output.motor(t)?HIGH:LOW);
 int event=key.tick(t,digitalRead(KEY)==LOW);
 if(event)Serial.printf("{\"t\":\"button\",\"ts\":%lu,\"action\":\"%s\"}\n",(unsigned long)t,event==1?"single":"double");
 delay(5);
}
