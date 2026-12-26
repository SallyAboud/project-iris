package org.nour.app;

import android.bluetooth.*;
import java.io.*;
import java.util.UUID;
import java.util.concurrent.*;

// Compatibility with the unmodified Iris-Glasses Classic SPP firmware.
// Android settings must have bonded the device before this connection.
final class IrisSerial {
 private final Main app;
 private final ScheduledExecutorService writer=Executors.newSingleThreadScheduledExecutor();
 private volatile BluetoothSocket current;
 private volatile boolean stopped;
 private volatile long lastStatus;
 private final static UUID SPP=UUID.fromString("00001101-0000-1000-8000-00805f9b34fb");
 IrisSerial(Main owner){app=owner;}
 void start(){new Thread(this::loop,"iris-spp").start();}
 void close(){
   stopped=true;writer.shutdownNow();
   closeSocket(current);
 }
 private void closeSocket(BluetoothSocket socket){
   if(socket!=null)try{socket.close();}catch(IOException ignored){}
 }
 private void send(BluetoothSocket socket,String command){
   if(stopped||socket==null||current!=socket)return;
   try{socket.getOutputStream().write((command+"\n").getBytes("US-ASCII"));}
   catch(IOException e){closeSocket(socket);}
 }
 void command(String command){
   if(stopped||!command.matches("STATUS|LOC|BEEP|CANCEL|SOS|VOICE|TEST|CAMERA"))return;
   BluetoothSocket socket=current;
   if(socket!=null)writer.execute(()->send(socket,command));
 }
 private BluetoothDevice lookup()throws IOException{
   BluetoothAdapter adapter=app.getSystemService(BluetoothManager.class).getAdapter();
   if(adapter==null||!adapter.isEnabled())throw new IOException("Bluetooth off");
   BluetoothDevice chosen=null;
   for(BluetoothDevice candidate:adapter.getBondedDevices()){
     if("Iris-Glasses".equals(candidate.getName())){
       if(chosen!=null)throw new IOException("Multiple Iris devices");
       chosen=candidate;
     }
   }
   return chosen;
 }
 private void loop(){
   boolean warned=false;
   while(!stopped){
     ScheduledFuture<?> heartbeat=null;
     boolean linked=false;
     try{
       BluetoothDevice board=lookup();
       if(board==null){app.emit("spp","pair");return;}
       BluetoothSocket socket=board.createRfcommSocketToServiceRecord(SPP);
       current=socket;
       if(stopped)break;
       ScheduledFuture<?> timeout=writer.schedule(()->closeSocket(socket),12,TimeUnit.SECONDS);
       socket.connect();timeout.cancel(false);
       lastStatus=System.nanoTime();
       heartbeat=writer.scheduleWithFixedDelay(()->{
         if(System.nanoTime()-lastStatus>12000000000L){closeSocket(socket);return;}
         send(socket,"STATUS");
       },0,1,TimeUnit.SECONDS);
       send(socket,"LOC");
       InputStream stream=socket.getInputStream();
       StringBuilder line=new StringBuilder();
       while(!stopped){
         int c=stream.read();
         if(c<0)break;
         if(c=='\n'){
           String message=line.toString();line.setLength(0);
           if(message.startsWith("STATUS,")){
             lastStatus=System.nanoTime();
             if(!linked){linked=true;warned=false;app.emit("spp","on");}
           }
           if(!stopped)app.emit("irisLine",message);
         }else if(c!='\r'){
           if(c<32||c>126||line.length()>=160)throw new IOException("Bad serial line");
           line.append((char)c);
         }
       }
     }catch(IOException|RuntimeException e){
       if(!stopped&&!linked&&!warned){app.emit("spp","retry");warned=true;}
     }finally{
       if(heartbeat!=null)heartbeat.cancel(false);
       closeSocket(current);current=null;
       if(!stopped&&linked)app.emit("spp","off");
     }
     if(!stopped)try{Thread.sleep(4000);}catch(InterruptedException e){return;}
   }
 }
}
