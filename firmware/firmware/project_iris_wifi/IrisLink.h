#pragma once
// 1 = Wi-Fi to the Android WebSocket receiver. 0 = original Bluetooth Classic SPP.
#define IRIS_WIFI 1
#if IRIS_WIFI
#include <WiFi.h>
#include <Preferences.h>
#include <WebSocketsClient.h>
#include <mbedtls/base64.h>
#include <mbedtls/md.h>
#include <atomic>

static const char *IRIS_SSID="YourPhoneHotspot";
static const char *IRIS_PASSWORD="YourHotspotPassword";
static const char *PHONE_IP="192.168.1.10"; // Android phone's LAN address, NOT the camera or laptop.
static WebSocketsClient irisSocket;
static std::atomic<bool> irisReady(false);
static uint8_t deviceKey[32];
static String deviceId, expectedProof;
static QueueHandle_t linesOut=nullptr, commandsIn=nullptr;
struct IrisPacket {char text[120];};
static String iris64(const uint8_t *buf,size_t size){
  unsigned char out[64]={}; size_t len=0;
  if(mbedtls_base64_encode(out,sizeof(out),&len,buf,size))return "";
  return String((char*)out);
}
static String irisMac(const uint8_t *challenge,const char *role){
  uint8_t input[24]={},result[32];
  memcpy(input,challenge,16); memcpy(input+16,role,strlen(role));
  if(mbedtls_md_hmac(mbedtls_md_info_from_type(MBEDTLS_MD_SHA256),deviceKey,32,input,16+strlen(role),result))return "";
  return iris64(result,32);
}
static void irisEvent(WStype_t type,uint8_t *data,size_t size){
  if(type==WStype_DISCONNECTED||type==WStype_CONNECTED){irisReady=false;expectedProof="";return;}
  if(type!=WStype_TEXT||size>512)return;
  String msg((char*)data,size);
  if(msg.startsWith("{\"t\":\"challenge\",")&&!irisReady){
    int pos=msg.indexOf("\"nonce\":\"");
    if(pos<0)return;
    String b64=msg.substring(pos+9,pos+33);
    uint8_t challenge[24],boardNonce[16];size_t n=0;
    if(mbedtls_base64_decode(challenge,sizeof(challenge),&n,(uint8_t*)b64.c_str(),b64.length())||n!=16)return;
    esp_fill_random(boardNonce,16);
    expectedProof=irisMac(boardNonce,"phone");
    String hello=String("{\"t\":\"hello\",\"proto\":1,\"board\":\"main\",\"fw\":\"iris-1.2\",\"device_id\":\"")+deviceId+
     "\",\"irisNonce\":\""+iris64(boardNonce,16)+"\",\"auth\":\""+irisMac(challenge,"main")+"\"}";
    irisSocket.sendTXT(hello);
  }else if(!irisReady && expectedProof.length()==44 && msg.startsWith("{\"t\":\"welcome\",") &&
    msg.indexOf(String("\"proof\":\"")+expectedProof+"\"")>=0){
    expectedProof="";irisReady=true;
  }else if(irisReady){
    for(const char *cmd:{"STATUS","LOC","BEEP","SOS","CANCEL","CAMERA"}){
      if(msg==String("{\"t\":\"iris_command\",\"cmd\":\"")+cmd+"\"}"){
        IrisPacket p={};strlcpy(p.text,cmd,sizeof(p.text));xQueueSend(commandsIn,&p,0);
      }
    }
  }
}
static void sendIrisLine(const char *line){
  if(!irisReady)return;
  IrisPacket p={};strlcpy(p.text,line,sizeof(p.text));
  if(xQueueSend(linesOut,&p,0)!=pdTRUE)Serial.println("Phone queue full. Check delivery.");
}
static void irisNetwork(void *){
  WiFi.mode(WIFI_STA);WiFi.setAutoReconnect(true);WiFi.begin(IRIS_SSID,IRIS_PASSWORD);
  irisSocket.begin(PHONE_IP,8765,"/main","");
  irisSocket.onEvent(irisEvent);irisSocket.setReconnectInterval(2500);
  irisSocket.enableHeartbeat(5000,3500,2);
  uint32_t retry=millis();
  for(;;){
    if(WiFi.status()==WL_CONNECTED){
      irisSocket.loop();
      IrisPacket p;
      if(irisReady && xQueueReceive(linesOut,&p,0)==pdTRUE){
        String json=String("{\"t\":\"iris\",\"line\":\"")+p.text+"\"}";
        irisSocket.sendTXT(json);
      }
    }else{
      if(irisReady){irisReady=false;irisSocket.disconnect();}
      if(millis()-retry>15000){WiFi.reconnect();retry=millis();}
    }
    if(!irisReady){xQueueReset(linesOut);xQueueReset(commandsIn);}
    vTaskDelay(pdMS_TO_TICKS(10));
  }
}
static void printLabel(){
  String value=iris64(deviceKey,32);value.replace("+","-");value.replace("/","_");value.replace("=","");
  Serial.println("sg1:"+deviceId+":"+value);
}
static void startIris(){
  linesOut=xQueueCreate(20,sizeof(IrisPacket));commandsIn=xQueueCreate(10,sizeof(IrisPacket));
  if(!linesOut||!commandsIn)return;
  WiFi.mode(WIFI_STA);
  Preferences store;
  if(!store.begin("iris",false))return;
  if(store.getBytesLength("deviceKey")!=32){
    esp_fill_random(deviceKey,32);
    if(store.putBytes("deviceKey",deviceKey,32)!=32){store.end();return;}
  }else if(store.getBytes("deviceKey",deviceKey,32)!=32){store.end();return;}
  store.end();
  char id[16];snprintf(id,sizeof(id),"SG-%06X",(unsigned)(ESP.getEfuseMac()>>24)&0xffffff);
  deviceId=id;
  Serial.println("Type LABEL on USB Serial to get the private Nour pairing label.");
  xTaskCreatePinnedToCore(irisNetwork,"irisNetwork",8192,nullptr,1,nullptr,0);
}
#else
#include <BluetoothSerial.h>
#endif
