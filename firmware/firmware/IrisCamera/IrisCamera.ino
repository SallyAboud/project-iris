// Project Iris / AI Thinker ESP32-CAM + OV2640 / Arduino ESP32 3.x
// Private LAN only. MJPEG on HTTP port 80 is unencrypted and unauthenticated.
// Default: standalone. Set USE_ENABLE_PIN true for a verified GPIO13 enable signal.
// Serial 115200: send p to toggle text preview. Leave off for normal use.
#include <WiFi.h>
#include "esp_camera.h"
#include "esp_http_server.h"
#include "img_converters.h"
#include <atomic>

const char *HOTSPOT_SSID = "YourPhoneHotspot";
const char *HOTSPOT_PASS = "YourHotspotPassword";
const bool USE_ENABLE_PIN = false;
const int PIN_ENABLE = 13;

static httpd_handle_t server = nullptr;
static std::atomic<bool> live(false);
static bool preview=false, joining=false, enabled=false;
static uint32_t changed=0, retryAt=0, lastPrint=0;
static SemaphoreHandle_t cameraLock;

static bool startCamera(){
  camera_config_t c={};
  c.pin_pwdn=32; c.pin_reset=-1; c.pin_xclk=0;
  c.pin_sccb_sda=26; c.pin_sccb_scl=27;
  c.pin_d7=35; c.pin_d6=34; c.pin_d5=39; c.pin_d4=36;
  c.pin_d3=21; c.pin_d2=19; c.pin_d1=18; c.pin_d0=5;
  c.pin_vsync=25; c.pin_href=23; c.pin_pclk=22;
  c.xclk_freq_hz=20000000;
  c.ledc_timer=LEDC_TIMER_0; c.ledc_channel=LEDC_CHANNEL_0;
  c.pixel_format=PIXFORMAT_JPEG; c.jpeg_quality=12;
  const bool ram=psramFound();
  c.frame_size=ram?FRAMESIZE_VGA:FRAMESIZE_QVGA;
  c.fb_count=ram?2:1;
  c.fb_location=ram?CAMERA_FB_IN_PSRAM:CAMERA_FB_IN_DRAM;
  c.grab_mode=ram?CAMERA_GRAB_LATEST:CAMERA_GRAB_WHEN_EMPTY;
  esp_err_t err=esp_camera_init(&c);
  if(err!=ESP_OK)Serial.printf("Camera init failed 0x%x\n",err);
  return err==ESP_OK;
}
static esp_err_t streamHandler(httpd_req_t *req){
  httpd_resp_set_type(req,"multipart/x-mixed-replace;boundary=frame");
  httpd_resp_set_hdr(req,"Cache-Control","no-store");
  while(live.load()){
    if(xSemaphoreTake(cameraLock,pdMS_TO_TICKS(1500))!=pdTRUE)return ESP_FAIL;
    camera_fb_t *fb=esp_camera_fb_get();
    if(!fb){xSemaphoreGive(cameraLock);return ESP_FAIL;}
    char header[100];
    int n=snprintf(header,sizeof(header),"\r\n--frame\r\nContent-Type: image/jpeg\r\nContent-Length: %u\r\n\r\n",(unsigned)fb->len);
    esp_err_t r=httpd_resp_send_chunk(req,header,n);
    if(r==ESP_OK)r=httpd_resp_send_chunk(req,(const char*)fb->buf,fb->len);
    esp_camera_fb_return(fb);
    xSemaphoreGive(cameraLock);
    if(r!=ESP_OK)return r;
    delay(10);
  }
  return httpd_resp_send_chunk(req,nullptr,0);
}
static void stopServer(){
  live=false;
  if(server)httpd_stop(server);
  server=nullptr;
}
static void startServer(){
  httpd_config_t cfg=HTTPD_DEFAULT_CONFIG();
  cfg.send_wait_timeout=2;
  if(httpd_start(&server,&cfg)!=ESP_OK){server=nullptr;return;}
  httpd_uri_t route={};
  route.uri="/"; route.method=HTTP_GET; route.handler=streamHandler;
  live=true;
  if(httpd_register_uri_handler(server,&route)!=ESP_OK){stopServer();return;}
  Serial.print("Nour camera IP: ");Serial.println(WiFi.localIP());
}
static void printPreview(){
  if(xSemaphoreTake(cameraLock,0)!=pdTRUE)return;
  camera_fb_t *fb=esp_camera_fb_get();
  if(fb){esp_camera_fb_return(fb);fb=esp_camera_fb_get();}
  static uint16_t pixels[80*60];
  bool ok=fb&&jpg2rgb565(fb->buf,fb->len,(uint8_t*)pixels,fb->width==640?JPG_SCALE_8X:JPG_SCALE_4X);
  if(fb)esp_camera_fb_return(fb);
  xSemaphoreGive(cameraLock);
  if(!ok){Serial.println("Preview unavailable");return;}
  const char ramp[]=" .:-=+*#%@";
  for(int y=0;y<60;y+=2){
    char line[81];
    for(int x=0;x<80;x++){
      uint16_t px=pixels[y*80+x];
      unsigned lum=2*(px>>11)+2*((px>>5)&63)+2*(px&31);
      line[x]=ramp[lum*9/250];
    }
    line[80]=0; Serial.println(line);
  }
}
void setup(){
  Serial.begin(115200);
  if(USE_ENABLE_PIN)pinMode(PIN_ENABLE,INPUT_PULLDOWN);
  cameraLock=xSemaphoreCreateMutex();
  if(!cameraLock||!startCamera()){delay(5000);ESP.restart();}
  Serial.println(USE_ENABLE_PIN?"Waiting for GPIO13 HIGH":"Standalone Wi-Fi camera enabled");
}
void loop(){
  const uint32_t t=millis();
  if(Serial.available()&&Serial.read()=='p')preview=!preview;
  if(preview&&t-lastPrint>=1000){lastPrint=t;printPreview();}
  bool want=!USE_ENABLE_PIN||digitalRead(PIN_ENABLE)==HIGH;
  if(want==enabled)changed=t;
  else if(t-changed>=50){
    enabled=want;
    if(!enabled){stopServer();WiFi.disconnect(true);WiFi.mode(WIFI_OFF);joining=false;Serial.println("Wi-Fi off");}
    retryAt=t;
  }
  if(enabled){
    if(WiFi.status()!=WL_CONNECTED){
      if(server){stopServer();joining=false;retryAt=t;}
      if(!joining||(int32_t)(t-retryAt)>=0){
        WiFi.mode(WIFI_STA);WiFi.begin(HOTSPOT_SSID,HOTSPOT_PASS);WiFi.setSleep(false);
        joining=true;retryAt=t+15000;Serial.println("Joining configured 2.4 GHz Wi-Fi...");
      }
    }else if(!server&&(joining||(int32_t)(t-retryAt)>=0)){
      joining=false;startServer();retryAt=t+2000;
    }
  }
  delay(10);
}
