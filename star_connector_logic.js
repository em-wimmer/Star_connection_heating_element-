/**
 * Shelly script for boiler heating element to be set via 3 switches connected to L1-L3
 * Creator: Dieter Stifter
 * Date 27.02.2026
 * Version 1.0 
 */
/*******************************************************************************************************/
/*                                  Set for each project individually                                  */
/*******************************************************************************************************/
const heating_power_rating = 1000;          // W Heizleistung pro Phase     
const hysteresis_for_energy_monitor = 100;  // W hysteris if the power drops over under the threshold
const time_cycle_interval = 0.2;            // t Zeitintervall in Minuten
const target_boiler_termperature = 71.5;    // °C Solltemperatur
const hysteresis_for_boiler_high = 0.5;     // °C Hysterese für Höchsttemperaturen
const minimum_temp_boiler = 45;             // °C Mindesttemperatur
const hysteresis_for_boiler_min = 1;        // °C Hyterese mit mindesttemperatur 
const min_temperature_active = true;        // True für Mindesttemperatur

let IP_CONFIG = {
    switch_state_1_get: "http://localhost/rpc/switch.GetStatus?id=0",
    switch_state_2_get: "http://localhost/rpc/switch.GetStatus?id=1",
    switch_state_3_get: "http://localhost/rpc/switch.GetStatus?id=2",
    switch_state_set:   "http://localhost/rpc/switch.Set?",
    temperatureBoiler: "http://192.168.0.170/rpc/Temperature.GetStatus?id=100",
    energyManager: "http://192.168.0.100/rpc/EM.GetStatus?id=0" //IP:192.168.0.100>>EVN misst die Gesamtleistung vom Netz
};

/*******************************************************************************************************/
/*                                           No change from here                                       */
/*******************************************************************************************************/
const HEATING_POWER_RATING_INIT = heating_power_rating;
const ENERGY_HYSTERESIS = hysteresis_for_energy_monitor;
const TIMER_INTERVAL = 10 * 6000 * time_cycle_interval;
const TARGET_TEMP = target_boiler_termperature;
const TARGET_HYSTERESIS = hysteresis_for_boiler_high;
const MIN_TEMP = minimum_temp_boiler;
const MIN_TEMP_HYSTERESIS = hysteresis_for_boiler_min;
let lastRequestTimes = {};
const MIN_REQUEST_INTERVAL_MS = 5000;
let isProcessing = false;
let turn_shelly_on = false; 

const BOIL_HIGH_TEMP = 0;
const BOIL_OK_TEMP = 1;
const BOIL_LOW_TEMP = 2;
var delay_consumer_state = 5;

const map = {
    0: [false, false],
    1: [true, false],
    2: [true, true],
};

const system_power_consumption = [
    0,
    HEATING_POWER_RATING_INIT * 2,
    HEATING_POWER_RATING_INIT * 3
];

let DATA_CONFIG = {
    phasesTotalEnergy: [0, 0, 0],

    // Only setting switches B and C of the EM3
    switchXSet: [0, 0],
    switchXStatus: [0, 0],
    currentTemp: 55,
    boilerTempMode: 0,
    system_state: 0,
    change_system: false
};

function throttledGet(url, callback) {
    let now = Date.now();
    if (!lastRequestTimes[url] || now - lastRequestTimes[url] > MIN_REQUEST_INTERVAL_MS) {
        lastRequestTimes[url] = now;
        Shelly.call("HTTP.get", { url: url }, callback);
    } else {
        //print("Throttled:", url);
    }
}

function set_switch_via_http_call(id, targetState) {
    url = IP_CONFIG.switch_state_set;
    Shelly.call(
            "HTTP.POST",
            {
                url: url,
                "body": { 'id': id, 'on': targetState }
            },
            function (result, errorcode, message) {
                if (errorcode !== 0) {
                //print("HTTP POST error on switch", id, ":", errorcode, message);
                } else {
                //print("Switch", id, "set to", targetState);
                }
            }
        )
}

function setSystemState(state) {
    let id = 1;

    for (var i = 1; i <= 2; i++) {
        id = i;
        set_switch_via_http_call(id, map[state][i-1])
    }

    DATA_CONFIG.switchXStatus = map[state].slice();
    //print("Switch 1: %d", DATA_CONFIG.switchXStatus[0], "  Switch 2:", DATA_CONFIG.switchXStatus[1]);
}

// Saves the values in the register
function energySavingManagement() {
    for (var i = 1; i >= 0; i--) {
        DATA_CONFIG.phasesTotalEnergy[1 + i] = DATA_CONFIG.phasesTotalEnergy[i];
    }
}

function checktempvalues() {
    if ((DATA_CONFIG.currentTemp > (TARGET_TEMP + TARGET_HYSTERESIS))) {
        DATA_CONFIG.boilerTempMode = BOIL_HIGH_TEMP;
    } else if ((DATA_CONFIG.currentTemp < (TARGET_TEMP - TARGET_HYSTERESIS)) && (DATA_CONFIG.currentTemp > (MIN_TEMP + MIN_TEMP_HYSTERESIS))) {
        DATA_CONFIG.boilerTempMode = BOIL_OK_TEMP;
    } else if (DATA_CONFIG.currentTemp < (MIN_TEMP - MIN_TEMP_HYSTERESIS) && min_temperature_active) {
        DATA_CONFIG.boilerTempMode = BOIL_LOW_TEMP;
    }
}

function SetHeating() {
    let largestPhaseEnergy = Math.max.apply(null, DATA_CONFIG.phasesTotalEnergy);
    let availablePower = (-1 * largestPhaseEnergy);

    let new_state = 0;
    
    let high_state = 0;
    for (var j = 0; j < system_power_consumption.length; j++) {
        if (availablePower >= system_power_consumption[j] + ENERGY_HYSTERESIS) {
            high_state = j;
        } else {
            break;
        }
    }
    let low_state = 0;
    for (var j = 0; j < system_power_consumption.length; j++) {
        if (availablePower >= system_power_consumption[j] - ENERGY_HYSTERESIS) {
            low_state = j;
        } else {
            break;
        }
    }

    if(high_state == low_state){
        new_state = high_state;
    }else if(DATA_CONFIG.system_state >= low_state){
        new_state = low_state;
    }else{
        new_state = high_state;
    }



    // Do not allow state 0 if temperature is too low
    if (new_state === 0 && DATA_CONFIG.boilerTempMode === BOIL_LOW_TEMP) {
        new_state = 1;
    }
    
    if (new_state != DATA_CONFIG.system_state) {
        //print("System state changed from", DATA_CONFIG.system_state, "to", new_state);
        DATA_CONFIG.system_state = new_state;
        DATA_CONFIG.change_system = true;
    } else if (DATA_CONFIG.switchXStatus[0] != map[new_state][0] ||
        DATA_CONFIG.switchXStatus[1] != map[new_state][1]) {
        //print("In case the calls did not get through check the state");
        DATA_CONFIG.change_system = true;
    } else {
        //print("Nothing changed");
        DATA_CONFIG.change_system = false;
    }
}

function monitorPowerConsumption() {
    Shelly.call(
        "HTTP.get", {
        "url": IP_CONFIG.energyManager,
    },
        function (result, errorcode, message) {
            if (errorcode == !0) {
                print(errorcode);
                print(message);
            } else {
                energySavingManagement();
                let res = JSON.parse(result.body);
                DATA_CONFIG.phasesTotalEnergy[0] = res.total_act_power - system_power_consumption[DATA_CONFIG.system_state];
                print("Total Power of system: ", res.total_act_power);
            }
        }
    );
};

function changestateConsumer(done) {
    monitorPowerConsumption();

    throttledGet(IP_CONFIG.temperatureBoiler, function (result2, error, message
    ) {
        if (error === 0) {
            try {
                let res = JSON.parse(result2.body);
                DATA_CONFIG.currentTemp = res.tC;
                print(currentTemp);
            } catch (e) { }
        }

        Timer.set(300, false, function () {
            // Determine the action on boilertemperature
            checktempvalues();

            // Set the system state depending on the gathered energy data
            SetHeating();


            if (DATA_CONFIG.boilerTempMode === BOIL_HIGH_TEMP) {
                setSystemState(0);
            DATA_CONFIG.system_state = 0; 
            } else if ((DATA_CONFIG.boilerTempMode === BOIL_OK_TEMP || DATA_CONFIG.boilerTempMode === BOIL_LOW_TEMP)
                && DATA_CONFIG.change_system === true) {
                setSystemState(DATA_CONFIG.system_state);
            }

        print("E1, ", DATA_CONFIG.phasesTotalEnergy[0], ",E2,", DATA_CONFIG.phasesTotalEnergy[1], ",E3,", DATA_CONFIG.phasesTotalEnergy[2],",sys,",DATA_CONFIG.system_state, ",temp,", DATA_CONFIG.currentTemp, "boil_mode", DATA_CONFIG.boilerTempMode);


            if (done) done();
        });
    });
}

function statusConsumer(done) {
    const calls = [
        { url: IP_CONFIG.switch_state_1_get, index: 0 },
        { url: IP_CONFIG.switch_state_2_get, index: 1 },
        { url: IP_CONFIG.switch_state_3_get, index: 2 },
    ];
    let i = 0;

    function runNext() {
        if (i >= calls.length) {
            if (done) done();
            if(turn_shelly_on == true)
                set_switch_via_http_call(0, true); 
            return;
        }

        let call = calls[i];
        throttledGet(call.url, function (result, errorcode, message) {
            if (errorcode === 0) {
                try {
                    let res = JSON.parse(result.body);
                    if (i == 0) {
                        // If switch 1 is any other state then 1 set it to 1
                        //print("Switch ",i,": ", res.output);
                        if(res.output === false){
                            turn_shelly_on = true;
                        }
                    } else {
                        //print("Switch", i, ": ", res.output);
                        DATA_CONFIG.switchXStatus[call.index - 1] = res.output;
                    }

                } catch (e) { }
            }

            i++;
            Timer.set(500, false, runNext);
        });
        

    }

    runNext();
}

Timer.set(
    TIMER_INTERVAL,
    true,
    function () {
        if (isProcessing) {
            //print("Skipping cycle: still processing previous one.");
            return;
        }

        isProcessing = true;
        changestateConsumer(function () {
            if (delay_consumer_state >= 4) {
                statusConsumer(function () {
                    delay_consumer_state = 0;
                    isProcessing = false;
                });
            } else {
                delay_consumer_state++;
                isProcessing = false;
            }
        });
    },
    null
);